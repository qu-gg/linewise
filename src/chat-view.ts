import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import { selectOptions, type OmpClient } from './acp.js';
import { groupModels } from './model-picker.js';
import { Approvals } from './approvals.js';
import { Questions } from './questions.js';
import { Attention, type AttentionEvent, type AttentionPolicy } from './attention.js';
import type { RequestApproval, RequestApprovalDecision } from './approvals.js';
import type { webviewMessage } from './state.js';
import { fileApproval } from './approval-prompts.js';
import { canonicalTempRoot } from './path-guard.js';
import type { Approval, ApprovalDecision } from './review.js';
import type { PerformanceDiagnostics } from './perf-diagnostics.js';
import { systemPayload, type SystemNotifier } from './system-notifications.js';
import { blockKey, withoutAttachments, type Snapshot, type SnapshotTurn } from './chat-snapshot.js';

export function isChatRequest(request: ReturnType<typeof webviewMessage.parse>): boolean {
  return [
    'approval',
    'approvalSettings',
    'questionAnswer',
    'questionCancel',
    'focus',
    'refreshSessions',
    'ready',
    'output',
    'perfFrame',
    'loadOlder',
  ].includes(request.type);
}

export function isHousekeepingMessage(message: unknown): boolean {
  const type = (message as { type?: unknown } | null)?.type;
  return type === 'focus' || type === 'ready';
}

export class ChatView {
  private view: vscode.WebviewView | undefined;
  private focused = false;
  private activeSession: string | undefined;
  private turnWindow = 16;
  private lastChanges: unknown;
  private lastIds: string[] = [];
  private lastTurns = new Map<string, number>();
  private lastBlocks = new Map<string, string[]>();
  private lastChrome = '';
  private lastHidden = 0;
  private readonly attention = new Attention();
  private readonly pendingToasts = new Set<number>();
  private toastSequence = 0;
  readonly approvals = new Approvals(() => this.publish());
  readonly questions = new Questions(() => this.publish());

  constructor(
    private readonly context: Pick<vscode.ExtensionContext, 'subscriptions' | 'extensionUri'>,
    private readonly output: vscode.OutputChannel,
    private readonly snapshot: () => unknown,
    private readonly dispatch: (message: unknown) => Promise<void>,
    private readonly reset: () => void = () => {},
    private readonly tempRoot: () => string | undefined = canonicalTempRoot,
    private readonly currentOwner: () => string = () => 'new',
    private readonly performance?: PerformanceDiagnostics,
    private readonly systemNotify?: SystemNotifier,
  ) {
    this.context.subscriptions.push(
      vscode.window.onDidChangeWindowState((state) => this.refocus(state)),
    );
  }

  private refocus(state: vscode.WindowState): void {
    if (!state.focused || !this.pendingToasts.size) return;
    this.pendingToasts.clear();
    void vscode.commands.executeCommand('notifications.hideToasts');
  }

  requestFileFor(
    owner: string,
    operation: Parameters<Approval>[0],
    signal?: AbortSignal,
    valid: () => boolean = () => false,
  ): Promise<ApprovalDecision> {
    if (!signal) return Promise.resolve('skip');
    const root = this.tempRoot();
    return this.requestFileDecisionFor(
      owner,
      fileApproval(operation, root === undefined ? {} : { tempRoot: root }),
      signal,
      valid,
    );
  }

  requestApprovalFor(owner: string): RequestApproval {
    const view = this.view;
    return async (prompt, signal, valid) => {
      if (!view) return false;
      const decision = await this.approvals.requestDecision(
        prompt,
        signal,
        () => this.view === view && vscode.workspace.isTrusted && valid(),
        owner,
      );
      switch (decision) {
        case 'allow':
          return true;
        case 'skip':
          return false;
        default:
          return decision;
      }
    };
  }

  requestFileDecisionFor(
    owner: string,
    prompt: Parameters<RequestApprovalDecision>[0],
    signal: AbortSignal,
    valid: () => boolean,
  ): Promise<ApprovalDecision> {
    const view = this.view;
    if (!view) return Promise.resolve('skip');
    return this.approvals.requestDecision(
      prompt,
      signal,
      () => this.view === view && vscode.workspace.isTrusted && valid(),
      owner,
    );
  }

  requestApproval: RequestApproval = (prompt, signal, valid) =>
    this.requestApprovalFor(this.currentOwner())(prompt, signal, valid);

  requestFileDecision: RequestApprovalDecision = (prompt, signal, valid) =>
    this.requestFileDecisionFor(this.currentOwner(), prompt, signal, valid);

  requestQuestionsFor(owner: string): Questions['request'] {
    const view = this.view;
    return (request, signal, valid, toolCallId) =>
      this.questions.requestFor(owner)(
        request,
        signal,
        () => Boolean(view) && this.view === view && vscode.workspace.isTrusted && valid(),
        toolCallId,
      );
  }

  requestQuestions: Questions['request'] = (request, signal, valid, toolCallId) =>
    this.requestQuestionsFor(this.currentOwner())(request, signal, valid, toolCallId);

  presentation() {
    const owner = this.currentOwner();
    return { ...this.approvals.snapshot(owner), ...this.questions.snapshot(owner) };
  }

  cancelOwner(owner: string): void {
    this.approvals.cancel(owner);
    this.questions.cancel(undefined, owner);
  }

  resolve(view: vscode.WebviewView): void {
    this.focused = false;
    this.approvals.cancel();
    this.questions.cancel();
    this.reset();
    this.view = view;
    const webview = view.webview;
    webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview')],
    };
    const resource = (file: string) =>
      webview
        .asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview', file))
        .toString();
    const nonce = randomBytes(18).toString('base64');
    webview.html = `<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src ${webview.cspSource}; font-src ${webview.cspSource}; script-src 'nonce-${nonce}';"><link rel="stylesheet" href="${resource('main.css')}"><title>Linewise</title></head><body><main id="app"></main><script nonce="${nonce}" src="${resource('main.js')}"></script></body></html>`;
    this.context.subscriptions.push(
      webview.onDidReceiveMessage((message) => {
        if (this.view === view) void this.dispatch(message);
      }),
      view.onDidDispose(() => {
        if (this.view === view) this.dispose();
      }),
    );
    this.resync();
  }

  async localAction(request: ReturnType<typeof webviewMessage.parse>): Promise<boolean> {
    if (request.type === 'perfFrame') {
      this.performance?.frame(request.frameMs);
      return true;
    }
    if (request.type === 'loadOlder') {
      const full = this.snapshot() as Snapshot;
      const total = Math.max(
        full.turnCount ?? 0,
        Array.isArray(full.turns) ? full.turns.length : 0,
      );
      if (total > 0) this.turnWindow = Math.min(this.turnWindow + 16, total);
      this.publish();
      return true;
    }
    if (request.type === 'focus') {
      this.focused = request.focused;
      return true;
    }
    const owner = this.currentOwner();
    if (request.type === 'questionAnswer') {
      this.questions.answer(request.id, request.answers, owner);
      return true;
    }
    if (request.type === 'questionCancel') {
      this.questions.cancel(request.id, owner);
      return true;
    }
    if (request.type === 'approval') {
      this.approvals.decide(request.id, request.decision, request.grant, owner);
      return true;
    }
    if (request.type === 'approvalSettings') {
      const active = this.approvals.snapshot(owner).approval;
      if (active?.id === request.id && active.configurable)
        await vscode.commands.executeCommand(
          'workbench.action.openSettings',
          '@id:omp.permissions.commandRules',
        );
      return true;
    }
    const actions: Record<string, () => void> = {
      ready: () => {
        this.approvals.cancel();
        this.questions.cancel();
        this.reset();
        this.resync();
      },
      output: () => this.output.show(),
      refreshSessions: () => this.resync(),
    };
    const action = actions[request.type];
    if (!action) return false;
    action();
    return true;
  }

  private resync(): void {
    this.lastIds = [];
    this.lastTurns.clear();
    this.lastBlocks.clear();
    this.lastChrome = '';
    this.publish();
  }

  publish(): void {
    const started = performance.now();
    const full = this.snapshot() as Snapshot;
    const all = Array.isArray(full.turns) ? full.turns : [];
    const switched = full.sessionId !== this.activeSession;
    if (switched) this.switchSession(full.sessionId);
    const turns = all.slice(-this.turnWindow);
    const total = Math.max(full.turnCount ?? 0, all.length);
    const hiddenTurns = total - turns.length;
    const changesChanged = full.changes !== this.lastChanges;
    this.lastChanges = full.changes;
    const outcome = switched
      ? this.sendFull(full, turns, hiddenTurns, changesChanged)
      : this.sendPatch(full, turns, hiddenTurns, changesChanged);
    if (outcome === undefined) return;
    const snapshotMs = performance.now() - started;
    this.performance?.record(snapshotMs, outcome.bytes);
    this.observeAttention(outcome.state);
  }

  private switchSession(sessionId: string | undefined): void {
    this.activeSession = sessionId;
    this.turnWindow = 16;
    this.lastChanges = undefined;
  }

  private canPatch(turns: SnapshotTurn[]): boolean {
    if (!turns.length || this.lastIds.length === 0) return false;
    if (turns.length < this.lastIds.length) return false;
    if (!this.lastIds.every((id, index) => turns[index]?.id === id)) return false;
    return turns.every((current) => typeof current.revision === 'number');
  }

  private sendPatch(
    full: Snapshot,
    turns: SnapshotTurn[],
    hiddenTurns: number,
    changesChanged: boolean,
  ): { bytes: number; state: Snapshot } | undefined {
    if (!this.canPatch(turns)) return this.sendFull(full, turns, hiddenTurns, changesChanged);
    const changed = turns
      .filter((current) => this.lastTurns.get(current.id) !== current.revision)
      .map((current) => this.patchTurn(current));
    const chrome: Record<string, unknown> = { ...full };
    delete chrome.turns;
    if (!changesChanged) delete chrome.changes;
    for (const key of ['approval', 'question', 'contextOffer']) chrome[key] ??= null;
    const hiddenChanged = hiddenTurns !== this.lastHidden;
    const chromeKey = JSON.stringify(chrome);
    const chromeChanged = chromeKey !== this.lastChrome;
    if (!changed.length && !hiddenChanged && !chromeChanged) return;
    this.track(turns, hiddenTurns);
    this.lastChrome = chromeKey;
    const bytes = this.post({
      v: 1,
      type: 'statePatch',
      state: {
        turns: changed,
        ...(chromeChanged ? { chrome } : {}),
        ...(hiddenChanged ? { hiddenTurns } : {}),
      },
    });
    return { bytes, state: full };
  }

  private patchTurn(turn: SnapshotTurn): SnapshotTurn {
    const clean = withoutAttachments(turn);
    const blocks = Array.isArray(turn.blocks) ? turn.blocks : undefined;
    if (!blocks) return clean;
    const previous = this.lastBlocks.get(turn.id);
    if (!previous) return { ...clean, blocks };
    const patches = blocks.flatMap((block, index) =>
      previous[index] === blockKey(block) ? [] : [{ index, block }],
    );
    if (patches.length === blocks.length) return { ...clean, blocks };
    return { ...clean, blocks: undefined, blockPatches: patches, blockCount: blocks.length };
  }

  private sendFull(
    full: Snapshot,
    turns: SnapshotTurn[],
    hiddenTurns: number,
    changesChanged: boolean,
  ): { bytes: number; state: Snapshot } | undefined {
    const baseline: Record<string, unknown> = { ...full };
    delete baseline.turns;
    delete baseline.changes;
    for (const key of ['approval', 'question', 'contextOffer']) baseline[key] ??= null;
    if (
      !turns.length &&
      !this.lastIds.length &&
      !changesChanged &&
      hiddenTurns === this.lastHidden &&
      JSON.stringify(baseline) === this.lastChrome
    )
      return;
    this.track(turns, hiddenTurns);
    const state = {
      ...full,
      turns: turns.map(withoutAttachments),
      hiddenTurns,
      ...(changesChanged ? {} : { changes: undefined }),
    };
    this.lastChrome = JSON.stringify(baseline);
    return { bytes: this.post({ v: 1, type: 'state', state }), state };
  }

  private track(turns: SnapshotTurn[], hiddenTurns: number): void {
    this.lastIds = turns.map((current) => current.id);
    this.lastTurns = new Map(turns.map((current) => [current.id, current.revision!]));
    this.lastBlocks = new Map(
      turns.map((current) => [
        current.id,
        Array.isArray(current.blocks) ? current.blocks.map(blockKey) : [],
      ]),
    );
    this.lastHidden = hiddenTurns;
  }

  private observeAttention(state: unknown): void {
    const focused =
      this.focused && this.view?.visible !== false && vscode.window.state?.focused !== false;
    for (const event of this.attention.observe(
      state as Parameters<typeof this.attention.observe>[0],
      this.notificationPolicy(),
      focused,
    ))
      void this.notify(event).catch(() =>
        this.output.appendLine('OMP notification could not be displayed.'),
      );
  }

  private notificationPolicy(): AttentionPolicy {
    const config = vscode.workspace.getConfiguration('omp');
    return {
      enabled: config.get('notifications.enabled', true),
      approval: config.get('notifications.approval', true),
      questions: config.get('notifications.questions', true),
      finished: config.get('notifications.finished', true),
      backgroundOnly: config.get('notifications.focus', 'background') === 'background',
    };
  }

  private async notify(event: AttentionEvent): Promise<void> {
    const config = vscode.workspace.getConfiguration('omp');
    const delivery = config.get<string>('notifications.delivery', 'auto');
    const sound = config.get<boolean>('notifications.sound', false);
    if (this.systemNotify && delivery !== 'workbench') {
      const result = await this.systemNotify(systemPayload(event.kind), { sound });
      if (result === 'delivered') return;
      if (result === 'failed' || delivery === 'system') {
        this.output.appendLine('OMP notification could not be displayed.');
      }
    }
    const messages = {
      approval: ['Linewise: Need approval', 'Review Approval'],
      questions: ['Linewise: Has questions', 'Answer Questions'],
      finished: ['Linewise: Session finished', 'Open Session'],
    } as const;
    const [message, action] = messages[event.kind]!;
    const toast = ++this.toastSequence;
    this.pendingToasts.add(toast);
    try {
      if ((await vscode.window.showInformationMessage(message, action)) !== action) return;
    } finally {
      this.pendingToasts.delete(toast);
    }
    if (!this.attention.current(event, this.snapshot())) return;
    await vscode.commands.executeCommand('omp.chat.focus');
    if (!this.attention.current(event, this.snapshot())) return;
    this.view?.show(false);
    this.post({ v: 1, type: 'focusAttention', ...event });
  }

  postModelCatalog(client: Pick<OmpClient, 'configOptions'>): void {
    const option = client.configOptions.find((candidate) => candidate.id === 'model');
    if (option?.type !== 'select') {
      this.post({ v: 1, type: 'modelCatalog', groups: [], current: '' });
      return;
    }
    this.post({
      v: 1,
      type: 'modelCatalog',
      groups: groupModels(selectOptions(option)),
      current: option.currentValue,
    });
  }

  readonly focusTerminals = (sessionId: string): void => {
    this.view?.show(false);
    this.post({ v: 1, type: 'focusTerminals', sessionId });
  };

  diagnosticsEnabled(): boolean {
    return this.performance?.active() ?? false;
  }

  post(message: unknown): number {
    const view = this.view;
    if (!view) return 0;
    const bytes = this.performance?.active() ? Buffer.byteLength(JSON.stringify(message)) : 0;
    // VS Code can resolve false while a view is hidden or reloading. Keep live
    // approvals there; a visible view that cannot receive posts is undeliverable.
    const failed = () => {
      if (this.view !== view || view.visible === false) return;
      this.approvals.cancel();
      this.questions.cancel();
      this.reset();
    };
    const undelivered = () => {
      if (this.view !== view) return;
      // The webview did not apply this state: never treat it as sent.
      this.invalidate();
    };
    void Promise.resolve(view.webview.postMessage(message)).then(
      (delivered) => {
        if (!delivered) {
          undelivered();
          failed();
        }
      },
      () => {
        undelivered();
        failed();
      },
    );
    return bytes;
  }

  private invalidate(): void {
    this.lastIds = [];
    this.lastTurns.clear();
    this.lastBlocks.clear();
    this.lastChrome = '';
  }

  dispose(): void {
    this.pendingToasts.clear();
    this.view = undefined;
    this.focused = false;
    this.approvals.cancel();
    this.questions.cancel();
    this.reset();
  }
}
