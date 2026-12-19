import * as vscode from 'vscode';
import path from 'node:path';
import { ChatView, isChatRequest, isHousekeepingMessage } from './chat-view.js';
import { ContextAttachments, isContextRequest } from './context.js';
import { isQueueRequest, type QueueRequest } from './follow-ups.js';
import { PathGuard, ReviewJournal } from './review.js';
import {
  sessionTurnCount,
  webviewMessage,
  type Attachment,
  type SavedSession,
  type StateStore,
} from './state.js';
import { ReviewEditor, WorkspaceFiles } from './workspace.js';
import { AttachmentStore } from './attachment-store.js';
import { reviewSummary } from './review-presentation.js';
import { promptRecents } from './session-presentation.js';
import { TaskDebouncer } from './task-debouncer.js';
import { SaveDebouncer } from './save-debouncer.js';
import { actionableChange } from './review-actionable.js';
import type { SessionGrants } from './session-grants.js';
import { canonicalTempRoot } from './path-guard.js';
import { hostLabel, type HostIdentity } from './host-identity.js';
import { assertWorkspaceRoot, savedWorkspaceRoot } from './host-root.js';
import { workspaceHost } from './storage-view.js';
import { ChangesCache } from './review-cache.js';
import type { PerformanceDiagnostics } from './perf-diagnostics.js';
import type { SystemNotifier } from './system-notifications.js';
import {
  OMP_TESTED_VERSION,
  ompVersionRequirement,
  parseOmpVersion,
  supportsOmpVersion,
} from './omp-version.js';
import { createSherpaSpeechBackend } from './speech-backend.js';
import { LocalSpeech } from './local-speech.js';
import { SPEECH_MODEL_DOWNLOAD_DETAIL, SPEECH_MODEL_DOWNLOAD_MESSAGE } from './speech-model.js';
import { deliverDictation, reportDictationError } from './speech-callbacks.js';
import { retentionPolicy } from './storage-policy.js';
import {
  editSession,
  inspectSession,
  isSessionRequest,
  removeSession,
  sessionList,
  type SessionRequest,
} from './sessions.js';

export type SidebarRequest = ReturnType<typeof webviewMessage.parse>;
export interface SessionStatus {
  connected: boolean;
  busy: boolean;
  running: boolean;
  available: boolean;
}

function sessionChangeError(
  status: Pick<SessionStatus, 'running' | 'available'> | undefined,
  request: SessionRequest,
): Error {
  if ((request.type === 'archiveSession' || request.type === 'renameSession') && status?.running)
    return new Error(
      `This session is running; Stop or wait before ${
        request.type === 'archiveSession' ? 'archiving' : 'renaming'
      } it.`,
    );
  if (status?.available === false)
    return new Error('Wait for this session operation to finish first.');
  return new Error('Wait for the current operation before changing sessions.');
}
interface ViewActions {
  snapshot: () => unknown;
  dispatch: (request: SidebarRequest) => Promise<void>;
  perform: (action: () => Promise<void>, clearError?: boolean) => Promise<void>;
  fileOwnerFor: (owner: string) => () => boolean;
  idle: (kind: 'config' | 'context' | 'review', action: () => Promise<void>) => Promise<void>;
  windowIdle: (action: () => Promise<void>) => Promise<void>;
  queue: (request: QueueRequest) => Promise<void>;
  busy: () => boolean;
  available: () => boolean;
  windowAvailable: (request?: SessionRequest) => boolean;
  newSessionAvailable: () => boolean;
  connected: () => boolean;
  reconnect: () => Promise<void>;
  drain: () => Promise<void>;
  disconnect: () => Promise<void>;
  resume: (session: SavedSession) => Promise<void>;
  focusSession: (id: string) => Promise<void>;
  isLive: (id: string) => boolean;
  retire: (id: string) => Promise<void>;
  status: (id: string) => SessionStatus | undefined;
  liveCount: () => number;
  liveSessionIds: () => readonly string[];
  grantsFor: (owner: string) => SessionGrants | undefined;
  clearGrants: (owner: string) => void;
  notifySystem?: SystemNotifier;
  performance?: PerformanceDiagnostics;
}

export class HostView {
  readonly chat: ChatView;
  readonly attachments: ContextAttachments;
  readonly files: WorkspaceFiles;
  readonly journal: ReviewJournal;
  readonly speech: LocalSpeech;
  private readonly editor: ReviewEditor;
  private readonly guard: PathGuard;
  private workspaceRoots: string[] = [];
  private readonly changesCache = new ChangesCache<ReturnType<typeof reviewSummary>[]>();
  private readonly persistence: SaveDebouncer;
  private readonly refreshes: TaskDebouncer;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly store: StateStore,
    private readonly output: vscode.OutputChannel,
    private readonly actions: ViewActions,
  ) {
    this.persistence = new SaveDebouncer(
      () => this.store.save(),
      250,
      (error) =>
        this.output.appendLine(
          `Review persistence failed: ${error instanceof Error ? error.message : String(error)}`,
        ),
    );
    this.refreshes = new TaskDebouncer(
      () =>
        this.actions.perform(async () => {
          await this.journal.refresh();
          this.chat.publish();
        }, false),
      150,
      (error) =>
        this.output.appendLine(
          `Review refresh failed: ${error instanceof Error ? error.message : String(error)}`,
        ),
    );
    this.chat = new ChatView(
      context,
      output,
      actions.snapshot,
      (message) => actions.perform(() => this.dispatch(message), !isHousekeepingMessage(message)),
      () => this.resetView(),
      () => this.journal.tempWriteRoot(),
      () => this.owner(),
      actions.performance,
      actions.notifySystem,
    );
    const attachments = new AttachmentStore(path.join(store.directory, 'attachments'));
    this.attachments = new ContextAttachments(attachments);
    const root = vscode.workspace.workspaceFolders?.[0]?.uri ?? vscode.Uri.file('/');
    this.files = new WorkspaceFiles(root, this.attachments);
    const roots = vscode.workspace.workspaceFolders?.map((folder) => folder.uri.fsPath) ?? [];
    this.workspaceRoots = roots;
    this.guard = new PathGuard(roots);
    this.journal = new ReviewJournal(
      this.files,
      this.guard,
      async () => false,
      async (changes) => {
        this.store.data.changes = [...changes];
        this.persistence.schedule();
        this.editor.refresh();
        this.chat.publish();
      },
      store.data.changes,
      {
        grantsFor: (owner) => this.actions.grantsFor(owner),
        decideFor: (owner, operation, signal) =>
          this.chat.requestFileFor(owner, operation, signal, this.actions.fileOwnerFor(owner)),
        tempRoot: canonicalTempRoot(),
      },
    );
    this.editor = new ReviewEditor(this.files, {
      changes: () => this.journal.list(this.owner()),
      available: actions.available,
      dispatch: (request) => actions.perform(() => this.dispatch(request)),
      edit: (id, text) =>
        actions.idle('review', async () => {
          this.change(id);
          await this.journal.updateProposal(id, text);
        }),
      reset: (id) =>
        actions.idle('review', async () => {
          this.change(id);
          await this.journal.resetProposal(id);
        }),
    });
    this.speech = this.createSpeech(context);
  }

  private createSpeech(context: vscode.ExtensionContext): LocalSpeech {
    const post = this.chat.post.bind(this.chat);
    const log = this.output.appendLine.bind(this.output);
    const perform = this.actions.perform.bind(this.actions);
    return new LocalSpeech({
      backend: createSherpaSpeechBackend({
        workerPath: path.join(context.extensionUri.fsPath, 'dist', 'speech-worker.cjs'),
      }),
      storageRoot: context.globalStorageUri.fsPath,
      configuredModel: () =>
        vscode.workspace.getConfiguration('omp').get<string>('speech.modelPath', ''),
      owner: () => this.owner(),
      publish: () => this.chat.publish(),
      deliver: (owner, text) => deliverDictation(owner, text, this.owner(), post),
      onError: (error) => reportDictationError(error, log, perform),
      confirmDownload: async () =>
        (await vscode.window.showInformationMessage(
          SPEECH_MODEL_DOWNLOAD_MESSAGE,
          { modal: true, detail: SPEECH_MODEL_DOWNLOAD_DETAIL },
          'Download',
        )) === 'Download',
      runWithProgress: (title, task, signal) => this.runWithProgress(title, task, signal),
      remote: () => Boolean(vscode.env.remoteName),
    });
  }

  private resetView(): void {
    this.clearGrants();
    void this.speech.cancel();
  }

  syncSpeech(): void {
    this.speech.ownerChanged(this.owner());
    if (this.actions.liveCount() > 0) void this.speech.warm();
  }

  speechPresentation(): ReturnType<LocalSpeech['snapshot']> & { autoSend: boolean } {
    return {
      ...this.speech.snapshot(),
      autoSend: vscode.workspace.getConfiguration('omp').get<boolean>('speech.autoSend', false),
    };
  }

  async toggleDictation(): Promise<void> {
    await vscode.commands.executeCommand('omp.chat.focus');
    return this.speech.toggle();
  }

  async dispose(): Promise<void> {
    await this.speech.dispose();
  }

  private runWithProgress<Result>(
    title: string,
    task: (
      report: (downloaded: number, total: number) => void,
      signal: AbortSignal,
    ) => Promise<Result>,
    signal?: AbortSignal,
  ): Promise<Result> {
    return Promise.resolve(
      vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title, cancellable: true },
        async (progress, token) => {
          const controller = new AbortController();
          const cancel = () => controller.abort();
          token.onCancellationRequested(cancel);
          signal?.addEventListener('abort', cancel, { once: true });
          if (signal?.aborted) controller.abort();
          let last = 0;
          try {
            return await task((downloaded, total) => {
              const percent = total > 0 ? Math.min(100, Math.floor((downloaded / total) * 100)) : 0;
              progress.report({
                message: `${percent}% (${(downloaded / 1_048_576).toFixed(1)} / ${(total / 1_048_576).toFixed(1)} MB)`,
                increment: percent - last,
              });
              last = percent;
            }, controller.signal);
          } finally {
            signal?.removeEventListener('abort', cancel);
          }
        },
      ),
    );
  }
  async initialize(): Promise<void> {
    await this.journal.refresh();
    const refresh = () => this.refreshes.schedule();
    this.context.subscriptions.push(
      ...this.editor.register(this.context.extensionUri),
      this.files.imageSnapshots,
      this.files.reviewChanges,
      this.files.reviewRequested,
      vscode.workspace.registerFileSystemProvider('omp-image', this.files.imageSnapshots, {
        isReadonly: true,
        isCaseSensitive: true,
      }),
      vscode.workspace.registerTextDocumentContentProvider('omp-review', {
        onDidChange: this.files.reviewChanges.event,
        provideTextDocumentContent: (uri) => this.files.reviewSnapshots.get(uri.toString()) ?? '',
      }),
      vscode.workspace.onDidChangeTextDocument(refresh),
      vscode.window.onDidChangeActiveTextEditor(() => this.chat.publish()),
      vscode.workspace.onDidChangeConfiguration(() => this.chat.publish()),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.updateWorkspaceRoots()),
      ...(vscode.workspace.onDidGrantWorkspaceTrust
        ? [vscode.workspace.onDidGrantWorkspaceTrust(() => this.clearGrants())]
        : []),
      vscode.commands.registerCommand('omp.addFileContext', (uri?: vscode.Uri) => {
        const selected = uri ?? vscode.window.activeTextEditor?.document.uri;
        return this.actions.perform(() => this.addFileContext(selected));
      }),
    );
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(folder, '**/*'),
      );
      this.context.subscriptions.push(
        watcher,
        watcher.onDidChange(refresh),
        watcher.onDidCreate(refresh),
        watcher.onDidDelete(refresh),
      );
    }
  }
  addSnapshots(snapshots: Attachment[]): Promise<void> {
    return this.actions.idle('context', async () => {
      await this.attachments.add(this.owner(), snapshots);
      this.chat.publish();
    });
  }
  contextPresentation() {
    const owner = this.owner();
    const uri = vscode.window.activeTextEditor?.document.uri;
    const enabled = vscode.workspace
      .getConfiguration('omp')
      .get<boolean>('context.activeEditorOffer', true);
    const supported = uri && this.files.acceptsContext(uri);
    const resource =
      enabled && supported && this.actions.available()
        ? { uri: uri.toString(), label: vscode.workspace.asRelativePath(uri, false) }
        : undefined;
    return {
      ...this.attachments.presentation(owner),
      contextOffer: this.attachments.offer(owner, resource),
    };
  }

  private addFileContext(uri?: vscode.Uri): Promise<void> {
    const owner = this.owner();
    return this.actions.idle('context', async () => {
      if (!uri) throw new Error('Choose a file or open an editor to attach context.');
      const snapshot = await this.files.fileContext(uri);
      if (this.owner() !== owner) throw new Error('Context owner changed during capture.');
      await this.attachments.add(owner, [snapshot]);
      await vscode.commands.executeCommand('omp.chat.focus');
      this.chat.publish();
    });
  }

  private async contextOffer(request: { type: 'attachOffer' | 'dismissOffer'; id: string }) {
    const owner = this.owner();
    const uri = this.attachments.offeredUri(owner, request.id);
    if (request.type === 'dismissOffer') {
      this.attachments.dismissOffer(owner, request.id);
      this.chat.publish();
      return;
    }
    if (vscode.window.activeTextEditor?.document.uri.toString() !== uri)
      throw new Error('The active-editor context offer is stale.');
    await this.addFileContext(vscode.Uri.parse(uri));
  }

  host(): HostIdentity {
    return workspaceHost(this.context);
  }

  hostLabel(): string {
    try {
      return hostLabel(this.host());
    } catch {
      return 'Unsupported workspace host';
    }
  }

  root(session?: SavedSession): vscode.WorkspaceFolder {
    const roots = vscode.workspace.workspaceFolders;
    if (!vscode.workspace.isTrusted) {
      this.clearGrants();
      throw new Error('Trust this workspace before running OMP.');
    }
    if (!roots?.length) throw new Error('Open a workspace folder to start OMP.');
    const identity = this.host();
    if (session) return savedWorkspaceRoot(identity, roots, session.root);
    return (
      (vscode.window.activeTextEditor &&
        vscode.workspace.getWorkspaceFolder(vscode.window.activeTextEditor.document.uri)) ||
      roots[0]!
    );
  }

  assertRoot(root: vscode.WorkspaceFolder): void {
    this.root();
    assertWorkspaceRoot(this.host(), vscode.workspace.workspaceFolders!, root);
  }

  async switchSession(): Promise<void> {
    await vscode.commands.executeCommand('omp.chat.focus');
    this.chat.post({ v: 1, type: 'showSessions' });
  }

  clearGrants(): void {
    const owner = this.owner();
    this.actions.clearGrants(owner);
    this.chat.cancelOwner(owner);
  }

  async flushPersistence(): Promise<void> {
    await this.persistence.flush();
  }

  private updateWorkspaceRoots(): void {
    void this.rebuildWorkspaceRoots();
  }

  private async rebuildWorkspaceRoots(): Promise<void> {
    const next = vscode.workspace.workspaceFolders?.map((folder) => folder.uri.fsPath) ?? [];
    const removed = this.workspaceRoots.filter((root) => !next.includes(root));
    this.workspaceRoots = next;
    this.guard.setWorkspaceRoots(next);
    if (removed.length) await this.journal.invalidateRemovedRoots(removed);
    this.refreshes.schedule();
  }

  async preflight(
    executable: string,
    run: (
      command: string,
      args: string[],
      options: { cwd: string; timeout: number; maxBuffer: number },
    ) => Promise<{ stdout: string }>,
  ) {
    const root = this.root();
    const label = this.hostLabel();
    let result: { stdout: string };
    try {
      result = await run(executable, ['--version'], {
        cwd: root.uri.fsPath,
        timeout: 15_000,
        maxBuffer: 65536,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`OMP could not be discovered on ${label}: ${message}`, { cause: error });
    }
    if (!supportsOmpVersion(result.stdout))
      throw new Error(
        `${ompVersionRequirement()} is required on ${label}; found ${result.stdout.trim() || 'no version'}.`,
      );
    const version = parseOmpVersion(result.stdout) ?? result.stdout.trim();
    this.output.appendLine(`Runtime: ${version}; host: ${label}; root: ${root.uri.toString()}`);
    const tested = version === OMP_TESTED_VERSION ? '' : ` (tested with ${OMP_TESTED_VERSION})`;
    await vscode.window.showInformationMessage(`OMP ${version} is available on ${label}${tested}.`);
  }

  async editPrompt(id: string, branch: () => Promise<void>) {
    try {
      await branch();
      this.chat.post({ v: 1, type: 'editResult', id, ok: true });
    } catch (error) {
      this.reportEditFailure(id);
      throw error;
    }
  }

  private reportEditFailure(id: string): void {
    const retained =
      this.active()?.turns.find((current) => current.id === id) ?? this.active()?.turns.at(-1);
    this.chat.post({ v: 1, type: 'editResult', id, ok: false, turnId: retained?.id });
  }

  async maintain(action: () => Promise<void>) {
    const before = this.store.data.sessions.map((session) => session.id);
    try {
      await action();
    } finally {
      const retained = new Set(this.store.data.sessions.map((session) => session.id));
      const removed = before.filter((id) => !retained.has(id));
      for (const id of removed) this.attachments.clear(id);
    }
  }

  active() {
    return this.store.data.sessions.find(
      (session) => session.id === this.store.data.activeSessionId,
    );
  }
  owner() {
    return this.active()?.id ?? 'new';
  }

  changes() {
    const started = performance.now();
    const active = this.active();
    const key = `${this.store.data.activeSessionId ?? 'new'}|${this.journal.revision(
      this.store.data.activeSessionId,
    )}|${active ? sessionTurnCount(active) : 0}|${active?.turns.at(-1)?.id ?? ''}`;
    const changes = this.changesCache.get(key, () => {
      this.editor.refresh();
      return this.journal
        .list(this.store.data.activeSessionId)
        .filter(actionableChange)
        .map((change) =>
          reviewSummary(
            change,
            (target) => vscode.workspace.asRelativePath(this.files.uri(target), false),
            active?.turns,
          ),
        );
    });
    this.actions.performance?.review(performance.now() - started);
    return changes;
  }

  sessionPresentation() {
    const live = this.actions.liveCount();
    const sessions = sessionList(this.store.data, (id) => this.attachments.count(id));
    return {
      sessionIds: this.store.data.sessions.map((session) => session.id),
      sessions: sessions.map((session) => ({
        ...session,
        ...(this.actions.status(session.id) ?? { connected: false, busy: false, running: false }),
        approvalCount: this.chat.approvals.count(session.id),
        questionCount: this.chat.questions.count(session.id),
      })),
      archive: {
        bytes: sessions.reduce(
          (total, session) => total + (session.archived ? session.archiveBytes : 0),
          0,
        ),
        budgetBytes: retentionPolicy.maximumStorageBytes,
      },
      promptHistory: promptRecents(this.store.data.sessions, this.active()),
      canNewSession: this.actions.newSessionAvailable(),
      liveSessions: live,
    };
  }

  private async manageSession(request: SessionRequest) {
    if (!this.actions.windowAvailable(request))
      throw sessionChangeError(this.actions.status(request.id), request);
    const saved = this.store.data.sessions.find((session) => session.id === request.id);
    if (!saved) throw new Error('The selected session no longer exists.');
    if (request.type === 'resumeSession') {
      if (saved.archivedAt !== undefined)
        throw new Error('Restore this archived session before resuming it.');
      await this.store.hydrate(saved);
      if (this.actions.isLive(request.id)) return this.actions.focusSession(request.id);
      await this.actions.resume(saved);
      return;
    }
    const action = request.type;
    if (action === 'openSession' && this.actions.isLive(request.id))
      return this.actions.focusSession(request.id);
    if (action === 'openSession') {
      await this.actions.windowIdle(async () => {
        await inspectSession(this.store, request.id);
        this.chat.publish();
      });
      return;
    }
    if (action === 'removeSession') return this.removeArchived(request);
    if (action === 'archiveSession') await this.actions.retire(request.id);
    await this.actions.windowIdle(async () => {
      await editSession(this.store, request.id, action, request.title);
      this.chat.publish();
    });
  }

  private async removeArchived(request: SessionRequest): Promise<void> {
    await this.actions.windowIdle(async () => {
      await removeSession(this.store, request.id, this.actions.liveSessionIds());
      this.chat.publish();
    });
  }

  private validatedRequest(message: unknown) {
    const parsed = webviewMessage.safeParse(message);
    if (!parsed.success) throw new Error('Invalid sidebar message.');
    return parsed.data;
  }

  async dispatch(message: unknown): Promise<void> {
    const request = this.validatedRequest(message);
    if (request.type === 'dictationToggle') return this.speech.toggle();
    if (isSessionRequest(request)) return this.manageSession(request);
    if (request.type === 'attachOffer' || request.type === 'dismissOffer')
      return this.contextOffer({ type: request.type, id: request.id });
    if ('hunkId' in request) return this.hunkAction(request);
    if (isQueueRequest(request)) return this.queue(request);
    if (isContextRequest(request))
      return this.actions.idle('context', () =>
        this.attachments.handle(this.owner(), request, this.files),
      );
    if (request.type === 'loadOlder') await this.store.hydrate(this.active());
    if (isChatRequest(request)) return void (await this.chat.localAction(request));
    if (['review', 'keep', 'discard', 'keepAll', 'discardAll'].includes(request.type))
      return this.review(request);
    if (['openFolder', 'copyTool', 'link', 'openImage'].includes(request.type))
      return this.utility(request);
    return this.actions.dispatch(request);
  }

  private async queue(request: QueueRequest) {
    try {
      await this.actions.queue(request);
    } finally {
      this.chat.publish();
    }
  }

  private change(id: string) {
    const change = this.journal
      .list(this.store.data.activeSessionId)
      .find((candidate) => candidate.id === id);
    if (!change) throw new Error('This change does not belong to the active session.');
    return change;
  }

  private async review(request: SidebarRequest) {
    if (request.type === 'review') {
      await this.refreshes.run();
      return this.files.review(this.change(request.id));
    }
    try {
      await this.actions.idle('review', async () => {
        if (request.type === 'keep' || request.type === 'discard') {
          this.change(request.id);
          if (request.type === 'keep') await this.journal.keep(request.id, request.text);
          else await this.journal.discard(request.id);
          return;
        }
        const session = this.active();
        if (!session) throw new Error('Select a session before resolving its changes.');
        for (const change of this.journal.list(session.id).filter(actionableChange)) {
          if (request.type === 'keepAll') await this.journal.keep(change.id);
          else await this.journal.discard(change.id);
        }
      });
    } finally {
      await this.refreshes.run();
      await this.flushPersistence();
    }
  }

  private async hunkAction(request: {
    type: 'hunkReview' | 'hunkKeep' | 'hunkDiscard';
    id: string;
    hunkId: string;
  }) {
    if (request.type === 'hunkReview') {
      await this.refreshes.run();
      return this.files.review(this.change(request.id), request.hunkId);
    }
    try {
      await this.actions.idle('review', async () => {
        this.change(request.id);
        await this.journal.resolveHunk(
          request.id,
          request.hunkId,
          request.type === 'hunkKeep' ? 'keep' : 'discard',
        );
      });
    } finally {
      await this.refreshes.run();
      await this.flushPersistence();
    }
  }

  private async utility(request: SidebarRequest) {
    if (request.type === 'openFolder') {
      await vscode.commands.executeCommand('vscode.openFolder');
      return;
    }
    if (request.type === 'openImage') return this.openImage(request.id);
    if (request.type === 'copyTool') return this.copyTool(request.id);
    if (request.type === 'link') {
      if (request.href.startsWith('#file:')) return this.files.open(request.href.slice(6));
      const uri = vscode.Uri.parse(request.href);
      if (!['https', 'http', 'mailto'].includes(uri.scheme))
        throw new Error('Only explicit web or email links are supported here.');
      await vscode.env.openExternal(uri);
    }
  }

  private async openImage(id: string) {
    const block = this.active()
      ?.turns.flatMap((current) => current.blocks)
      .find((candidate) => candidate.id === id && candidate.kind === 'image' && candidate.image);
    if (!block?.image) throw new Error('Image is no longer available.');
    const uri = this.files.imageSnapshots.capture(block.image);
    await vscode.commands.executeCommand('vscode.open', uri);
  }

  private async copyTool(id: string) {
    const block = this.active()
      ?.turns.flatMap((current) => current.blocks)
      .find((candidate) => candidate.id === id && ['tool', 'text'].includes(candidate.kind));
    if (!block) throw new Error('Output is no longer available.');
    await vscode.env.clipboard.writeText(
      block.command ? `${block.command}\n${block.text}` : block.text,
    );
  }
}
