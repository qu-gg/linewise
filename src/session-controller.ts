import * as vscode from 'vscode';
import type { SessionNotification } from '@agentclientprotocol/sdk';
import { turnAttachments } from './context.js';
import { safeError, type OmpClient } from './acp.js';
import { finishToolScope } from './cleanup-recovery.js';
import { assertPromptAllowed, type HandoffSeedDetails, type HandoffSummary } from './history.js';
import type { Attachment, SavedSession, StateStore, Turn } from './state.js';
import type { HostTools } from './host-tools.js';
import { setTurnChildren } from './session-children.js';
import { configureSession, establishConnection, type BoundSession } from './session-start.js';
import type {
  BrowserActionStatus,
  BrowserAccessibility,
  BrowserFrameListener,
  BrowserPreview,
  BrowserUserAction,
} from './browser-live.js';
import { sessionRoots, type SessionRoots, type SessionSlot } from './session-roots.js';
import { branchSession, type BranchHost, type BranchOutcome } from './conversation.js';
import { runPrompt, startTurn } from './session-prompt.js';
import {
  applyNativeToolInput,
  applyNotification,
  applyRetryNotification,
} from './session-presentation.js';
import { hostSnapshot } from './host-snapshot.js';
import type { HostView, SessionStatus } from './host-view.js';
import { HostOperations, type Operation } from './host-operations.js';
import { ModelRoutes, type AppliedRoute, type LaunchRoute } from './model-route.js';
import { OpenRouterRoutes } from './model-routes.js';
import { retryLastTurn } from './retry-turn.js';
import { defaultPermissionMode } from './host-permissions.js';
import { FollowUps, type QueueRequest } from './follow-ups.js';
import { SessionGrants } from './session-grants.js';
import { ContextLimitView } from './context-limit-view.js';
import type { MemoryPresentation } from './memory-status.js';
import type { MemoryOperation } from './memory-client.js';
import type {
  MemoryFile,
  MemoryItem,
  MemoryMutation,
  MemoryStatus,
  MemorySuccess,
} from './memory-protocol.js';
import { COMPACTION_THRESHOLD_KEY } from './compaction-settings.js';
import {
  CONTINUE_IN_NEW_SESSION,
  EXPORT_SESSION,
  NEW_SESSION,
  NativeBudgetNotice,
} from './native-budget.js';
import {
  DEFAULT_NATIVE_SESSION_MIB,
  nativeSessionBudgetBytes,
  nativeSessionBudgetTitle,
} from './native-session-budget.js';
import { assertNativeBudget, NativeBudgetError } from './storage-files.js';
import type { PermissionMode } from './terminal-policy.js';
import { PublishThrottle } from './publish-throttle.js';
import type { PerformanceDiagnostics } from './perf-diagnostics.js';

export interface HandoffDraft {
  owner: string;
  text: string;
  attachments: Attachment[];
}

export interface SessionControllerHost {
  view: HostView;
  store: StateStore;
  context: vscode.ExtensionContext;
  output: vscode.OutputChannel;
  performance?: PerformanceDiagnostics;
  providerCatalog: OpenRouterRoutes;
  run: (
    command: string,
    args: string[],
    options: { cwd: string; timeout: number; maxBuffer: number },
  ) => Promise<{ stdout: string }>;
  slot: SessionSlot;
  permissionMode?: PermissionMode;
  focusVersion(): number;
  focused(controller: SessionController): void;
  closed(controller: SessionController): void;
  showBrowser(controller: SessionController): Promise<void>;
  continueWithContext(controller: SessionController, draft: HandoffDraft): Promise<void>;
}

export class SessionController extends HostOperations {
  private client: OmpClient | undefined;
  private tools: HostTools | undefined;
  private currentTurn: Turn | undefined;
  private turnAbort: AbortController | undefined;
  private compacting = false;
  private commands: string[] = [];
  private error = '';
  private cleanupMessage = '';
  private permissionMode: PermissionMode | undefined;
  private activeRoute: AppliedRoute | undefined;
  private liveId: string | undefined;
  private savedId: string | undefined;
  private memory: MemoryPresentation | undefined;
  private ending = false;
  private readonly publishThrottle: PublishThrottle;
  private readonly nativeBudget = new NativeBudgetNotice();
  private readonly followUps = new FollowUps();
  private readonly grants = new SessionGrants();
  private readonly limits: ContextLimitView;
  private readonly modelRoutes: ModelRoutes;
  constructor(private readonly host: SessionControllerHost) {
    super();
    this.publishThrottle = new PublishThrottle(() => this.host.view.chat.publish());
    this.permissionMode = host.permissionMode;
    this.limits = new ContextLimitView(
      {
        connected: () => Boolean(this.client?.connected),
        available: () => !this.operation,
        idle: (kind, action) => this.idleOperation(kind, action),
        reconnect: () => this.connect(false),
      },
      () => this.rootPath(),
      host.output,
      {
        get: (key, fallback) => vscode.workspace.getConfiguration('omp').get(key, fallback),
        persist: async (value) => {
          await vscode.workspace
            .getConfiguration('omp')
            .update(COMPACTION_THRESHOLD_KEY, value, vscode.ConfigurationTarget.Global);
        },
      },
    );
    this.modelRoutes = new ModelRoutes(
      (model) => host.providerCatalog.providers(model),
      () => this.publish(),
      () => this.client,
      () => this.session(),
      (session) => host.view.journal.list(session.id).length,
    );
  }

  protected operationStarted(kind: Operation): void {
    if (['connect', 'history', 'disconnect'].includes(kind)) this.followUps.clear();
    this.error = '';
    this.publish();
  }

  protected operationSettled(status?: Turn['status']): void {
    if (status) this.followUps.settle(status);
    void this.host.view.flushPersistence().catch((error) => {
      this.host.output.appendLine(`Review persistence failed: ${safeError(error)}`);
    });
    this.publishNow();
  }

  get slot(): SessionSlot {
    return this.host.slot;
  }

  get sessionId(): string | undefined {
    return this.liveId ?? this.savedId;
  }

  get isNew(): boolean {
    return !this.liveId && !this.savedId;
  }

  get isLive(): boolean {
    return Boolean(this.client?.connected || this.connecting);
  }

  get effectivePermissionMode(): PermissionMode {
    return this.permissionMode ?? defaultPermissionMode();
  }

  select(saved?: SavedSession): void {
    this.savedId = saved?.id;
    this.liveId = undefined;
  }

  get sessionGrants(): SessionGrants {
    return this.grants;
  }

  idle(kind: 'config' | 'context' | 'review', action: () => Promise<void>): Promise<void> {
    return this.idleOperation(kind, action);
  }

  drain(): Promise<void> {
    return this.drainQueue();
  }

  get isAvailable(): boolean {
    return !this.operation;
  }

  get isBusy(): boolean {
    return this.busy;
  }

  status(): SessionStatus {
    const busy = this.operation?.kind === 'prompt';
    return {
      connected: Boolean(this.client?.connected),
      busy,
      running: busy || this.currentTurn?.status === 'running',
      available: !this.operation,
    };
  }

  get memoryPresentation(): MemoryPresentation | undefined {
    return this.memory;
  }

  private memoryClient(): OmpClient {
    const client = this.client;
    if (!client?.connected || !client.memoryAvailable)
      throw new Error('Native memory control is unavailable.');
    if (!this.memory?.available || this.memory.effective === 'off')
      throw new Error('Memory is off or unavailable for this session.');
    return client;
  }

  private memoryCall(operation: MemoryOperation): Promise<MemorySuccess> {
    return this.idleOperation('history', () => this.memoryClient().memory(operation));
  }

  async memoryStatus(): Promise<MemoryStatus> {
    const result = await this.memoryCall({ action: 'status' });
    if (result.kind !== 'status') throw new Error('Unexpected memory status response.');
    return result.status;
  }

  async memorySearch(query: string, limit = 20): Promise<MemoryItem[]> {
    const result = await this.memoryCall({ action: 'search', query, limit });
    if (result.kind !== 'search') throw new Error('Unexpected memory search response.');
    return result.items;
  }

  async memoryInspect(memoryId: string): Promise<MemoryItem> {
    const result = await this.memoryCall({ action: 'inspect', memoryId });
    if (result.kind !== 'inspect') throw new Error('Unexpected memory row response.');
    return result.item;
  }

  async memoryFiles(): Promise<MemoryFile[]> {
    const result = await this.memoryCall({ action: 'local' });
    if (result.kind !== 'local') throw new Error('Unexpected local memory response.');
    return result.files;
  }

  async memoryForget(memoryId: string): Promise<MemoryMutation> {
    const result = await this.memoryCall({ action: 'forget', memoryId });
    if (result.kind !== 'mutation') throw new Error('Unexpected memory mutation response.');
    return result.mutation;
  }

  async memoryInvalidate(memoryId: string, replacementId?: string): Promise<MemoryMutation> {
    const result = await this.memoryCall({
      action: 'invalidate',
      memoryId,
      ...(replacementId ? { replacementId } : {}),
    });
    if (result.kind !== 'mutation') throw new Error('Unexpected memory mutation response.');
    return result.mutation;
  }

  memoryClear(): Promise<void> {
    return this.idleOperation('history', () => this.memoryClient().clearMemory());
  }

  session(): SavedSession | undefined {
    const id = this.liveId ?? this.savedId;
    return id ? this.host.store.data.sessions.find((saved) => saved.id === id) : undefined;
  }

  owner(): string {
    return this.liveId ?? this.savedId ?? 'new';
  }

  private rootPath(): string {
    try {
      return this.host.view.root(this.session()).uri.fsPath;
    } catch {
      return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
    }
  }

  private executable(): string {
    return vscode.workspace.getConfiguration('omp').get<string>('executablePath', 'omp');
  }

  private publish = () => this.publishThrottle.schedule();

  private publishNow = () => this.publishThrottle.now();

  private clearGrants(): void {
    this.grants.clear();
    this.host.view.chat.cancelOwner(this.owner());
  }

  private connectionPermissionMode(): PermissionMode {
    if (!vscode.workspace.isTrusted) this.permissionMode = undefined;
    return this.permissionMode ?? defaultPermissionMode();
  }

  async connect(fresh = false, selected?: SavedSession, launch?: LaunchRoute): Promise<void> {
    const { saved, replace } = this.prepareSelection(fresh, selected);
    if (saved?.archivedAt !== undefined)
      throw new Error('Restore this archived session before resuming it.');
    const operation = this.beginOperation('connect');
    this.clearGrants();
    this.announceFresh(fresh);
    this.savedId = saved?.id;
    this.modelRoutes.clearPendingFor(fresh, selected, launch);
    this.activeRoute = undefined;
    this.commands = [];
    const token = this.host.focusVersion();
    try {
      const permissions = this.connectionPermissionMode();
      const roots = await sessionRoots(this.host.store.directory, this.slot);
      await this.finishTools();
      await this.client?.stop();
      const binding = await this.establish(saved, replace, launch, permissions, roots, token);
      this.permissionMode = permissions;
      this.liveId = this.savedId = binding.id;
      this.ending = false;
      if (launch) this.activeRoute = { provider: launch.provider, label: launch.label };
      if (this.host.focusVersion() === token) this.host.focused(this);
    } catch (error) {
      await this.failedConnection(error);
    } finally {
      this.endOperation(operation);
    }
  }

  private prepareSelection(
    fresh: boolean,
    selected: SavedSession | undefined,
  ): { saved: SavedSession | undefined; replace: SavedSession | undefined } {
    return {
      saved: selected ?? (fresh ? undefined : this.session()),
      replace: fresh ? this.session() : undefined,
    };
  }

  private announceFresh(fresh: boolean): void {
    if (fresh)
      this.host.output.appendLine(`New chat: replacing ${this.session()?.id ?? 'no active chat'}.`);
  }

  private async establish(
    saved: SavedSession | undefined,
    replace: SavedSession | undefined,
    launch: LaunchRoute | undefined,
    permissions: PermissionMode,
    roots: SessionRoots,
    token: number,
  ): Promise<BoundSession> {
    return establishConnection({
      view: this.host.view,
      store: this.host.store,
      executable: this.executable(),
      run: this.host.run,
      guard: vscode.Uri.joinPath(this.host.context.extensionUri, 'dist', 'omp-guard.js').fsPath,
      fixture:
        this.host.context.extensionMode === vscode.ExtensionMode.Test
          ? process.env.VS_OMP_TEST_FIXTURE
          : undefined,
      configuredModel: vscode.workspace.getConfiguration('omp').get<string>('model', ''),
      permissions,
      saved,
      replace,
      launch,
      owner: () => this.owner(),
      claimFocus: () => this.host.focusVersion() === token,
      roots,
      limits: this.limits,
      grants: this.grants,
      children: (turnId, children) =>
        setTurnChildren(turnId, children, this.currentTurn, this.session(), () => this.publish()),
      showBrowser: () => this.host.showBrowser(this),
      toolInput: (turnId, toolCallId, input) =>
        applyNativeToolInput(this.currentTurn, turnId, toolCallId, input) && this.publish(),
      update: (notification) => this.update(notification),
      retry: (event) => applyRetryNotification(this.currentTurn, event) && this.publish(),
      closed: (closed, owned) => this.clientClosed(closed, owned),
      setClient: (client, tools) => {
        this.client = client;
        this.tools = tools;
        this.cleanupMessage = '';
      },
      setError: (message) => {
        this.error = message;
      },
      log: (message) => this.host.output.append(message),
      clearPending: () => this.modelRoutes.clearPending(),
      refreshRoutes: (sessionId) => {
        this.liveId = sessionId;
        this.savedId = sessionId;
        void this.modelRoutes.refresh();
      },
      setMemory: (memory) => {
        this.memory = memory;
      },
    });
  }

  private async failedConnection(error: unknown): Promise<never> {
    this.error = safeError(error);
    try {
      await this.client?.stop();
    } finally {
      this.client = undefined;
      this.memory = undefined;
      this.limits.threshold.clear();
      this.limits.policy.clear();
      if (!this.tools?.cleanupFailed) this.tools = undefined;
    }
    throw error;
  }

  async prompt(text: string): Promise<void> {
    await this.followUps.run(
      () => this.promptNow(text),
      () => this.drainQueue(),
    );
  }

  async queue(request: QueueRequest): Promise<void> {
    try {
      await this.followUps.handle(this.owner(), request, {
        busy: this.busy,
        idle: !this.operation,
        capture: () => this.host.view.attachments.capture(this.owner()),
        clearAttachments: () => this.host.view.attachments.clear(this.owner()),
        drain: () => this.drainQueue(),
      });
    } finally {
      this.publish();
    }
  }

  private nativeSessionLimitBytes(): number {
    return nativeSessionBudgetBytes(
      vscode.workspace
        .getConfiguration('omp.storage')
        .get<number>('maximumNativeSessionMiB', DEFAULT_NATIVE_SESSION_MIB),
    );
  }

  private restoreDraft(text: string): void {
    if (!text) return;
    if (this.host.view.active()?.id === this.owner())
      this.host.view.chat.post({ v: 1, type: 'draft', text });
  }

  private offerNativeBudget(
    text: string,
    attached: Attachment[],
    owner: string,
    limitBytes: number,
  ): void {
    const choices = [
      ...(this.commands.includes('handoff') ? [CONTINUE_IN_NEW_SESSION] : []),
      EXPORT_SESSION,
      NEW_SESSION,
    ];
    this.nativeBudget.offer({
      choose: async () =>
        vscode.window.showWarningMessage(
          nativeSessionBudgetTitle(limitBytes),
          {
            modal: true,
            detail:
              'Existing history is retained. Continue with context in a new session, export this session, or start a new session.',
          },
          ...choices,
        ),
      continueSession: () =>
        this.host.continueWithContext(this, { owner, text, attachments: attached }),
      exportSession: async () => {
        await vscode.commands.executeCommand('omp.exportSession');
      },
      newSession: async () => {
        await vscode.commands.executeCommand('omp.newSession');
      },
      restoreDraft: () => this.restoreDraft(text),
      log: (line) => this.host.output.appendLine(line),
    });
  }

  private async enforceNativeBudget(
    session: SavedSession,
    text: string,
    attached: Attachment[],
    owner: string,
  ): Promise<void> {
    const limitBytes = this.nativeSessionLimitBytes();
    try {
      await assertNativeBudget(this.host.store, session.id, limitBytes);
    } catch (error) {
      if (error instanceof NativeBudgetError)
        this.offerNativeBudget(text, attached, owner, limitBytes);
      throw error;
    }
  }

  private requirePromptIdle(): void {
    if (!this.operation) return;
    throw new Error(
      this.operation.kind === 'config'
        ? 'Finish the current permission or model change before sending a prompt.'
        : 'Wait for the current operation before sending a prompt.',
    );
  }

  private promptNeedsConnection(): boolean {
    return Boolean(this.modelRoutes.pendingLaunch() || !this.client?.connected || !this.tools);
  }

  private async connectPromptTarget(): Promise<void> {
    const launch = this.modelRoutes.pendingLaunch();
    if (launch) await this.connect(true, undefined, launch);
    if (!this.client?.connected || !this.tools) await this.connect();
  }

  private async promptNow(
    text: string,
    attach = true,
    originalAttachment?: Attachment | Attachment[],
    enforceNativeBudget = true,
  ): Promise<void> {
    this.requirePromptIdle();
    assertPromptAllowed(text);
    const attachmentOwner = this.owner();
    const attached = this.host.view.attachments.capture(
      attachmentOwner,
      originalAttachment,
      attach,
    );
    if (this.promptNeedsConnection()) await this.connectPromptTarget();
    const client = this.client!;
    const tools = this.tools!;
    const session = this.session();
    if (!session) throw new Error('No active session.');
    const operation = this.beginOperation('prompt');
    const abort = new AbortController();
    this.turnAbort = abort;
    let current: Turn | undefined;
    try {
      if (enforceNativeBudget)
        await this.enforceNativeBudget(session, text, attached, attachmentOwner);
      const turn = startTurn(session, text, attached);
      current = turn;
      this.currentTurn = turn;
      if (attach) this.host.view.attachments.clear(attachmentOwner);
      this.publish();
      await runPrompt({
        client,
        tools,
        store: this.host.store,
        session,
        current: turn,
        attached,
        attachments: this.host.view.attachments,
        abort,
        cwd: vscode.Uri.parse(session.root).fsPath,
        valid: () => this.turnValid(client, turn),
        release: () => {
          this.turnAbort = undefined;
          this.currentTurn = undefined;
        },
        finishTools: () => this.finishTools(tools),
        log: (message) => this.host.output.appendLine(message),
        sendLive: (message) => this.host.view.chat.post(message),
      });
    } finally {
      this.turnAbort = undefined;
      this.currentTurn = undefined;
      this.endOperation(operation, current?.status);
    }
  }

  async branchHistory(
    id: string,
    boundary: 'before' | 'after',
    replacement?: string,
    draftReplacement = false,
  ): Promise<void> {
    if (this.operation) throw new Error('Wait for the current operation before changing history.');
    const host: BranchHost = {
      client: this.client,
      store: this.host.store,
      session: () => this.session(),
      closeBrowser: () => this.closeBrowser(),
      adopt: (cloned, selected, before) => this.adopt(cloned, selected, before),
    };
    this.clearGrants();
    const operation = this.beginOperation('history');
    let outcome: BranchOutcome | undefined;
    try {
      outcome = await branchSession(host, id, boundary, replacement, draftReplacement);
    } finally {
      this.endOperation(operation);
    }
    if (outcome?.detached && outcome.draft !== undefined)
      await this.host.view.attachments.restore(this.owner(), outcome.selected, true);
    if (outcome?.send !== undefined)
      await this.promptNow(outcome.send, false, turnAttachments(outcome.selected));
    else if (outcome?.draft !== undefined) {
      this.host.view.chat.post({ v: 1, type: 'draft', text: outcome.draft });
      this.publish();
    }
  }
  async adopt(cloned: SavedSession, selected: Turn, before: boolean): Promise<void> {
    this.liveId = this.savedId = cloned.id;
    await this.host.view.attachments.restore(cloned.id, selected, before);
    this.host.focused(this);
  }
  async retry(id: string): Promise<void> {
    await retryLastTurn(this.host.view, id, (turnId, prompt) =>
      this.branchHistory(turnId, 'before', prompt),
    );
  }

  async sessionCommand(command: 'compact' | 'context'): Promise<void> {
    if (!this.client?.connected || !this.commands.includes(command))
      throw new Error(`OMP has not advertised /${command} for this session.`);
    if (this.operation)
      throw new Error('Wait for the current operation before running a session command.');
    const usage = command === 'compact' ? this.session()?.usage : undefined;
    if (usage) usage.stale = true;
    this.compacting = command === 'compact';
    this.publish();
    try {
      await this.promptNow(`/${command}`, false, undefined, false);
    } finally {
      this.compacting = false;
      this.publish();
      if (usage) await this.host.store.save();
    }
  }

  async prepareHandoff(): Promise<HandoffSummary> {
    const client = this.client;
    if (!client?.connected || !client.historyAvailable || !this.commands.includes('handoff'))
      throw new Error('Native handoff is unavailable for this session.');
    if (this.operation) throw new Error('Wait for the current operation before handing off.');
    const before = await client.history();
    const priorCompaction = before.entries.findLast((entry) => entry.type === 'compaction')?.id;
    this.compacting = true;
    this.publish();
    try {
      await this.promptNow('/handoff', false, undefined, false);
      const summary = await client.handoffSummary();
      if (summary.entryId === priorCompaction)
        throw new Error('OMP did not commit a new handoff summary.');
      return summary;
    } finally {
      this.compacting = false;
      this.publish();
    }
  }

  async seedHandoff(summary: string, details: HandoffSeedDetails): Promise<void> {
    const client = this.client;
    if (!client?.connected || !client.historyAvailable)
      throw new Error('Native handoff seeding is unavailable.');
    if (this.operation) throw new Error('Wait for the current operation before seeding context.');
    await client.seedHandoff(summary, details);
  }

  async permissions(mode: PermissionMode, confirmed: boolean): Promise<void> {
    await this.idleOperation('config', async () => {
      if (!this.tools) throw new Error('Start a session before changing permissions.');
      this.tools.setPermissions(mode, confirmed);
      this.permissionMode = this.tools.permissions;
    });
  }

  async selectModelRoute(value: string): Promise<void> {
    await this.idleOperation('config', async () => this.modelRoutes.select(value));
  }

  postModelCatalog(): void {
    if (this.client && !this.operation) this.host.view.chat.postModelCatalog(this.client);
  }

  terminals(): Promise<void> | undefined {
    return this.tools?.pickTerminal(this.host.view.chat.focusTerminals);
  }

  async configure(id: 'model' | 'thinking' | 'mode', value: string): Promise<void> {
    await this.idleOperation('config', async () => {
      await configureSession(this.client, this.host.store, id, value);
      if (id === 'model') {
        this.modelRoutes.modelChanged();
        this.activeRoute = undefined;
        await this.limits.refresh(this.executable(), this.host.run, value);
      }
    });
    if (id === 'model') void this.modelRoutes.refresh();
  }

  contextLimit(tokens: number): Promise<void> {
    return this.limits.change(tokens);
  }

  browserUrl(): string | undefined {
    return this.tools?.browserUrl();
  }

  mirror = () => this.tools?.browsers.mirror() ?? Promise.resolve(undefined);
  onDidChange = (listener: () => void) => this.tools?.browsers.onDidChange(listener) ?? (() => {});
  onDidAction = (listener: (status: BrowserActionStatus) => void) =>
    this.tools?.browsers.onDidAction(listener) ?? (() => {});
  startFrames = (pageId: string, listener: BrowserFrameListener) =>
    this.tools?.browsers.startFrames(pageId, listener) ?? Promise.resolve(async () => {});
  interact = (action: BrowserUserAction) =>
    this.tools?.browsers.interact(action) ??
    Promise.reject(new Error('No owned browser page is open.'));
  preview = (action: BrowserUserAction): Promise<BrowserPreview> =>
    this.tools?.browsers.preview(action) ??
    Promise.reject(new Error('No owned browser page is open.'));
  selection = (pageId: string) =>
    this.tools?.browsers.selection(pageId) ??
    Promise.reject(new Error('No owned browser page is open.'));
  accessibility = (pageId: string): Promise<BrowserAccessibility> =>
    this.tools?.browsers.accessibility(pageId) ??
    Promise.reject(new Error('No owned browser page is open.'));

  closeBrowser = () => this.tools?.closeBrowser() ?? Promise.resolve();

  private abortActiveTurn(): void {
    this.followUps.clear(true);
    this.turnAbort?.abort();
    void this.client?.cancel().catch((error) => {
      this.host.output.appendLine(`Cancel notification failed: ${safeError(error)}`);
    });
  }

  async cancel(): Promise<void> {
    if (this.operation && !this.busy) throw new Error('Wait for the current operation to finish.');
    this.abortActiveTurn();
    try {
      this.clearGrants();
      await this.finishTools(this.tools, true);
    } finally {
      this.publish();
    }
  }

  async disconnect(): Promise<void> {
    this.ending = true;
    try {
      const client = this.client;
      let stopped: Promise<void> | undefined;
      if (this.busy) {
        this.abortActiveTurn();
        stopped = client?.stop();
        await this.waitIdle();
      }
      await this.idleOperation('disconnect', async () => {
        this.activeRoute = undefined;
        this.limits.threshold.clear();
        this.limits.policy.clear();
        this.modelRoutes.clear();
        this.turnAbort?.abort();
        const notified = client?.cancel().catch((error) => {
          this.host.output.appendLine(`Cancel notification failed: ${safeError(error)}`);
        });
        try {
          await Promise.all([stopped ?? client?.stop(), notified]);
        } finally {
          this.clearGrants();
          await this.finishTools();
        }
      });
      this.liveId = undefined;
      this.memory = undefined;
      this.followUps.clear(true);
      this.host.closed(this);
    } catch (error) {
      this.ending = false;
      throw error;
    }
  }

  async dispose(): Promise<void> {
    this.publishThrottle.dispose();
    this.ending = true;
    this.followUps.clear();
    this.operation = { kind: 'shutdown' };
    try {
      const stopped = this.client?.stop(true);
      this.turnAbort?.abort();
      await stopped;
    } finally {
      this.clearGrants();
      await this.finishTools();
      this.memory = undefined;
      await this.host.view.flushPersistence();
    }
  }

  private turnValid(client: OmpClient, current: Turn): boolean {
    return (
      this.client === client &&
      (this.currentTurn === current || this.currentTurn === undefined) &&
      this.busy
    );
  }

  private async finishTools(tools = this.tools, preserveBrowser = false): Promise<void> {
    const result = await finishToolScope(tools, preserveBrowser);
    if (result.status === 'clean') {
      this.cleanupMessage = '';
      return;
    }
    this.cleanupMessage = result.message;
    this.error = result.message;
    if (this.tools === tools) this.tools = undefined;
    this.host.output.appendLine(result.message);
    this.publish();
    if (result.cause !== undefined) throw result.cause;
  }

  private update(notification: SessionNotification): void {
    const started = performance.now();
    this.commands = applyNotification(
      this.client!,
      this.session(),
      this.currentTurn,
      notification,
      this.commands,
      this.connecting,
    );
    this.host.performance?.update(
      performance.now() - started,
      this.followUps.snapshot(this.owner()).queued.length,
    );
    this.publish();
  }

  private async drainQueue(): Promise<void> {
    const owner = this.owner();
    await this.followUps.drain(
      owner,
      () => this.owner() === owner && !this.operation && Boolean(this.client?.connected),
      async (item) => {
        await this.promptNow(item.text, false, item.attachments);
      },
    );
    this.publish();
  }

  private clientClosed(client: OmpClient, tools: HostTools): void {
    if (this.client !== client) return;
    this.turnAbort?.abort();
    this.memory = undefined;
    this.clearGrants();
    void this.finishTools(tools).catch(() => {});
    if (
      !this.ending &&
      !this.cleanupMessage &&
      !['connect', 'disconnect', 'shutdown'].includes(this.operation?.kind ?? '')
    )
      this.error = 'OMP stopped unexpectedly. Reconnect to continue.';
    this.publish();
  }

  fileApprovalOwner(): () => boolean {
    const turn = this.currentTurn;
    const client = this.client;
    const operation = this.operation;
    return () =>
      !!turn &&
      this.currentTurn === turn &&
      this.client === client &&
      this.operation === operation &&
      this.busy;
  }

  clearOwnedGrants(): void {
    this.grants.clear();
  }

  setError(message: string): void {
    this.error = message;
    this.publish();
  }

  snapshot() {
    return hostSnapshot(this.host.view, {
      client: this.client,
      operation: this.operation,
      permissionMode: this.permissionMode,
      compacting: this.compacting,
      commands: this.commands,
      browserUrl: this.tools?.browserUrl() ?? '',
      host: this.host.view.hostLabel(),
      workspace: vscode.workspace.workspaceFolders?.[0]?.name ?? '',
      error: this.error,
      activeRoute: this.activeRoute,
      modelRoute: this.modelRoutes.presentation(),
      session: this.session(),
      owner: this.owner(),
      followUps: this.followUps,
      grants: this.grants,
      limits: this.limits,
      memory: this.memory,
    });
  }
}
