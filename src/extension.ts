import * as vscode from 'vscode';
import { execFile, spawn } from 'node:child_process';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { safeError } from './acp.js';
import { initializeStorage } from './storage-view.js';
import { HostView } from './host-view.js';
import { HostOperations, type Operation } from './host-operations.js';
import { registerHostCommands, testSurface } from './host-activation.js';
import { routeRequest, type RequestHandlers } from './request-router.js';
import { OpenRouterRoutes } from './model-routes.js';
import { SessionController, type HandoffDraft } from './session-controller.js';
import { removeSessionRoots } from './session-roots.js';
import { PerformanceDiagnostics } from './perf-diagnostics.js';
import { openIntegratedBrowser } from './integrated-browser.js';
import { BrowserView } from './browser-surface.js';
import { MemoryInspector } from './memory-inspector.js';
import { MemoryConfigurator } from './memory-config.js';
import type { QueueRequest } from './follow-ups.js';
import {
  deliverSystemNotification,
  type NotificationProcess,
  type NotificationSpawn,
} from './system-notifications.js';
import { inspectSession, type SessionRequest } from './sessions.js';
import { emptyRouteCatalog, routePresentation } from './model-route.js';
import {
  configPresentation,
  connectionPresentation,
  sessionPresentation,
} from './session-presentation.js';
import type { Attachment, SavedSession, StateStore } from './state.js';
import type { HandoffSummary } from './history.js';
import type { PermissionMode } from './terminal-policy.js';

const execute = promisify(execFile);
const spawnNotification: NotificationSpawn = (command, args) =>
  spawn(command, args, {
    shell: false,
    stdio: 'ignore',
    windowsHide: true,
  }) as unknown as NotificationProcess;
let application: OmpView | undefined;

export async function activate(context: vscode.ExtensionContext) {
  const output = vscode.window.createOutputChannel('Linewise');
  const performance = new PerformanceDiagnostics(
    () => vscode.workspace.getConfiguration('omp').get<boolean>('diagnostics.performance', false),
    (line) => output.appendLine(line),
  );
  let owner: OmpView;
  const storage = await initializeStorage(
    context,
    (action) => owner.perform(() => owner.manageStorage(action)),
    () => owner.liveSessionIds(),
    (ms) => performance.save(ms),
  );
  process.env.VS_OMP_STORAGE_ROOT = storage.directory;
  process.env.VS_OMP_EXTENSION_ROOT = path.join(context.extensionUri.fsPath, 'dist');
  process.env.VS_OMP_ARTIFACTS_ROOT = path.join(storage.directory, 'omp-sessions');
  owner = application = new OmpView(context, storage, output, performance);
  await application.initialize();
  context.subscriptions.push(
    output,
    vscode.window.registerWebviewViewProvider('omp.chat', application),
  );
  registerHostCommands(context, output, application);
  if (context.extensionMode !== vscode.ExtensionMode.Test) void application.offerMemorySetup();
  return {
    status: () => application?.snapshot(),
    ...testSurface(context, storage, application, application.attach),
  };
}

export async function deactivate(): Promise<void> {
  await application?.dispose();
}

class OmpView extends HostOperations implements vscode.WebviewViewProvider {
  private readonly view: HostView;
  private readonly controllers: SessionController[] = [];
  private readonly permissionModes = new Map<string, PermissionMode>();
  private focusedController: SessionController | undefined;
  private focusCount = 0;
  private slotSequence = 0;
  private windowError = '';
  private readonly providerCatalog = new OpenRouterRoutes();
  private readonly performance: PerformanceDiagnostics;
  private readonly browserView: BrowserView;
  private readonly memoryInspector = new MemoryInspector({
    identity: () => {
      const controller = this.current();
      const memory = controller?.memoryPresentation;
      return {
        owner: controller?.owner() ?? '',
        sessionId: controller?.sessionId,
        backend: memory?.effective,
        available: memory?.available === true,
        connected: controller?.status().connected === true,
      };
    },
    status: () => this.requireController().memoryStatus(),
    search: (query) => this.requireController().memorySearch(query),
    inspect: (memoryId) => this.requireController().memoryInspect(memoryId),
    files: () => this.requireController().memoryFiles(),
    forget: (memoryId) => this.requireController().memoryForget(memoryId),
    invalidate: (memoryId, replacementId) =>
      this.requireController().memoryInvalidate(memoryId, replacementId),
    clear: () => this.requireController().memoryClear(),
  });

  private readonly memoryConfigurator = new MemoryConfigurator({
    presentation: () => this.current()?.memoryPresentation,
    connected: () => this.current()?.status().connected === true,
    reconnect: () => this.connect(false),
    dismissed: () => this.context.workspaceState.get('omp.memory.setupDismissed', false),
    dismiss: async () => this.context.workspaceState.update('omp.memory.setupDismissed', true),
  });

  protected operationStarted(_kind: Operation): void {
    this.publish();
  }

  protected operationSettled(): void {
    this.publish();
  }

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly store: StateStore,
    private readonly output: vscode.OutputChannel,
    performance: PerformanceDiagnostics,
  ) {
    super();
    this.view = new HostView(context, store, output, {
      snapshot: () => this.snapshot(),
      dispatch: (request) => routeRequest(request, this.handlers),
      perform: (action, clearError) => this.perform(action, clearError),
      fileOwnerFor: (owner) => this.controllerFor(owner)?.fileApprovalOwner() ?? (() => false),
      idle: (kind, action) =>
        this.current()?.idle(kind, action) ?? this.idleOperation(kind, action),
      windowIdle: (action) => this.idleOperation('context', action),
      queue: (request) => this.queueController(request).queue(request),
      busy: () => this.current()?.isBusy ?? false,
      available: () => this.current()?.isAvailable ?? !this.operation,
      windowAvailable: (request) => this.windowAvailable(request),
      newSessionAvailable: () => !this.operation,
      connected: () => this.current()?.status().connected ?? false,
      reconnect: () => this.connectFocused(),
      drain: () => this.current()?.drain() ?? Promise.resolve(),
      disconnect: () => this.disconnectFocused(),
      resume: (session) => this.resumeSession(session),
      focusSession: (id) => this.focusSession(id),
      isLive: (id) => Boolean(this.controllerFor(id)?.isLive),
      retire: (id) => this.retire(id),
      status: (id) => this.controllerFor(id)?.status(),
      liveCount: () => this.liveSessionIds().length,
      liveSessionIds: () => this.liveSessionIds(),
      grantsFor: (owner) => this.controllerFor(owner)?.sessionGrants,
      clearGrants: (owner) => this.controllerFor(owner)?.clearOwnedGrants(),
      notifySystem: (payload) =>
        deliverSystemNotification(spawnNotification, process.platform, payload),
      performance,
    });
    this.browserView = new BrowserView({
      attach: async (snapshot) => {
        await this.view.addSnapshots([snapshot]);
        await vscode.commands.executeCommand('omp.chat.focus');
      },
    });
    this.performance = performance;
    const trust = vscode.workspace.onDidGrantWorkspaceTrust?.(() => {
      void this.closeBrowser();
      this.browserView.bind(undefined);
      this.memoryInspector.dispose();
    });
    if (trust) this.context.subscriptions.push(trust);
  }
  initialize = () => this.view.initialize();

  resolveWebviewView = (view: vscode.WebviewView) => this.view.chat.resolve(view);

  dispatch = (message: unknown): Promise<void> => this.view.dispatch(message);

  attach = (snapshots: Attachment[]) => this.view.addSnapshots(snapshots);

  private current(): SessionController | undefined {
    const active = this.store.data.activeSessionId;
    if (active) return this.controllers.find((controller) => controller.sessionId === active);
    return this.focusedController?.isNew ? this.focusedController : undefined;
  }

  private controllerFor(id: string): SessionController | undefined {
    return this.controllers.find((controller) => controller.sessionId === id);
  }

  liveSessionIds(): string[] {
    return this.controllers.flatMap((controller) =>
      controller.isLive && controller.sessionId ? [controller.sessionId] : [],
    );
  }

  private windowAvailable(request?: SessionRequest): boolean {
    if (this.operation) return false;
    if (!request) return true;
    const target = this.controllerFor(request.id);
    const focus = request.type === 'openSession' || request.type === 'resumeSession';
    return (focus && target?.isLive === true) || target?.isAvailable !== false;
  }

  private requireController(): SessionController {
    const controller = this.current();
    if (!controller) throw new Error('Start a session before using this control.');
    return controller;
  }

  private nextSlot(): string {
    const index = ++this.slotSequence;
    if (index === 1) return 'primary';
    if (index === 2) return 'secondary';
    return `session-${index}`;
  }

  private createController(
    saved?: SavedSession,
    permissionMode?: PermissionMode,
  ): SessionController {
    for (const stale of [...this.controllers]) {
      if (!stale.isLive && stale !== this.focusedController && stale.sessionId !== saved?.id)
        this.removeController(stale);
    }
    const controller = new SessionController({
      view: this.view,
      store: this.store,
      context: this.context,
      output: this.output,
      performance: this.performance,
      providerCatalog: this.providerCatalog,
      run: execute,
      slot: this.nextSlot(),
      permissionMode:
        permissionMode ??
        (saved ? this.permissionModes.get(saved.id) : this.current()?.effectivePermissionMode),
      focusVersion: () => this.focusCount,
      focused: (focused) => this.setFocused(focused),
      closed: (closed) => this.removeController(closed),
      showBrowser: (controller) => this.browserView.show(controller),
      continueWithContext: (controller, draft) => this.continueWithContext(controller, draft),
    });
    controller.select(saved);
    this.controllers.push(controller);
    return controller;
  }

  focusVersion = () => this.focusCount;

  private setFocused(controller: SessionController): void {
    this.focusCount++;
    this.focusedController = controller;
    this.store.data.activeSessionId = controller.sessionId;
    this.browserView.bind(controller);
    this.publish();
  }

  private promptController(sessionId: string | undefined): SessionController {
    if (!sessionId) {
      const current = this.current();
      if (current) return current;
      const controller = this.createController(this.view.active());
      this.setFocused(controller);
      return controller;
    }
    const existing = this.controllerFor(sessionId);
    if (existing) {
      if (existing.isLive || this.store.data.activeSessionId === sessionId) return existing;
      throw new Error('This session is not connected. Reconnect before sending a prompt.');
    }
    const saved = this.store.data.sessions.find((session) => session.id === sessionId);
    if (!saved || this.store.data.activeSessionId !== sessionId)
      throw new Error('This session is not connected. Reconnect before sending a prompt.');
    const controller = this.createController(saved);
    this.setFocused(controller);
    return controller;
  }

  private queueController(request: QueueRequest): SessionController {
    if (!request.sessionId) return this.requireController();
    const controller = this.controllerFor(request.sessionId);
    if (!controller?.isLive)
      throw new Error('This session is not connected. Reconnect before changing its queue.');
    return controller;
  }

  private removeController(controller: SessionController): void {
    const index = this.controllers.indexOf(controller);
    if (index >= 0) this.controllers.splice(index, 1);
    if (this.focusedController === controller) {
      const next = this.controllers.find((candidate) => candidate.isLive);
      this.focusedController = next;
      if (next) this.store.data.activeSessionId = next.sessionId;
    }
    this.browserView.bind(this.focusedController);
    this.publish();
    void removeSessionRoots(this.store.directory, controller.slot).catch(() => {});
  }

  private async connectFocused(): Promise<void> {
    if (this.operation) throw new Error('Wait for the current operation to finish.');
    let controller = this.current();
    if (!controller) {
      const saved = this.view.active();
      if (saved?.archivedAt !== undefined)
        throw new Error('Restore this archived session before resuming it.');
      controller = this.createController(saved);
      this.setFocused(controller);
    }
    await controller.connect(false);
  }

  private async newSession(): Promise<void> {
    if (this.operation) throw new Error('Wait for the current operation to finish.');
    const previous = this.current();
    const previousId = this.store.data.activeSessionId;
    const controller = this.createController();
    this.store.data.activeSessionId = undefined;
    this.setFocused(controller);
    try {
      await controller.connect(true);
    } catch (error) {
      this.removeController(controller);
      if (previous) this.focusedController = previous;
      this.store.data.activeSessionId = previous?.sessionId ?? previousId;
      this.publish();
      throw error;
    }
  }

  private restoreSourceDraft(sourceId: string, text: string): void {
    if (text && this.store.data.activeSessionId === sourceId)
      this.view.chat.post({ v: 1, type: 'draft', text });
  }

  private async prepareHandoffForTransfer(
    source: SessionController,
    draft: HandoffDraft,
  ): Promise<{ sourceId: string; sourceLabel: string; handoff: HandoffSummary }> {
    const sourceSession = source.session();
    if (!sourceSession) throw new Error('No active session to continue.');
    const sourceId = sourceSession.id;
    const sourceLabel = (sourceSession.title ?? sourceSession.label ?? 'Session').slice(0, 180);
    try {
      const handoff = await source.prepareHandoff();
      return { sourceId, sourceLabel, handoff };
    } catch (error) {
      this.restoreSourceDraft(sourceId, draft.text);
      throw error;
    }
  }

  private async commitHandoffSession(
    controller: SessionController,
    prepared: Awaited<ReturnType<OmpView['prepareHandoffForTransfer']>>,
    draft: HandoffDraft,
    permissionMode: PermissionMode,
  ): Promise<void> {
    await controller.connect(true);
    const newId = controller.sessionId;
    if (!newId) throw new Error('New session did not return an identifier.');
    const at = Date.now();
    await controller.seedHandoff(prepared.handoff.summary, {
      fromSessionId: prepared.sourceId,
      fromLabel: prepared.sourceLabel,
      createdAt: at,
    });
    const created = this.store.data.sessions.find((saved) => saved.id === newId);
    if (!created) throw new Error('New session record is unavailable.');
    created.handoff = {
      fromSessionId: prepared.sourceId,
      fromLabel: prepared.sourceLabel,
      at,
      summaryBytes: Buffer.byteLength(prepared.handoff.summary, 'utf8'),
    };
    created.label = `${prepared.sourceLabel} (continued)`.slice(0, 200);
    created.lastActivityAt = at;
    this.permissionModes.set(newId, permissionMode);
    await this.view.attachments.set(newId, draft.attachments);
    if (draft.owner !== newId) this.view.attachments.clear(draft.owner);
    this.store.data.activeSessionId = newId;
    await this.store.save();
    this.publish();
    if (draft.text) this.view.chat.post({ v: 1, type: 'draft', text: draft.text });
  }

  private async discardFailedController(controller: SessionController): Promise<void> {
    if (controller.isLive) await controller.disconnect().catch(() => {});
    if (this.controllers.includes(controller)) this.removeController(controller);
  }

  private async removeFailedSession(newId: string): Promise<void> {
    const created = this.store.data.sessions.find((saved) => saved.id === newId);
    const createdFile = created?.sessionFile;
    this.store.data.sessions = this.store.data.sessions.filter((saved) => saved.id !== newId);
    this.view.attachments.clear(newId);
    if (createdFile && /^[\w.-]+\.jsonl$/.test(createdFile))
      await rm(path.join(this.store.directory, 'omp-sessions', createdFile), {
        force: true,
      }).catch(() => {});
    await this.store.save().catch(() => {});
  }

  private restoreHandoffFocus(
    previousFocused: SessionController | undefined,
    previousId: string | undefined,
    sourceId: string,
    draftText: string,
  ): void {
    if (previousFocused) this.focusedController = previousFocused;
    this.store.data.activeSessionId = previousFocused?.sessionId ?? previousId;
    this.browserView.bind(this.focusedController);
    this.publish();
    this.restoreSourceDraft(sourceId, draftText);
  }

  private async rollbackHandoff(
    controller: SessionController,
    prepared: Awaited<ReturnType<OmpView['prepareHandoffForTransfer']>>,
    previousFocused: SessionController | undefined,
    previousId: string | undefined,
    draft: HandoffDraft,
  ): Promise<void> {
    const newId = controller.sessionId;
    await this.discardFailedController(controller);
    if (newId) await this.removeFailedSession(newId);
    this.restoreHandoffFocus(previousFocused, previousId, prepared.sourceId, draft.text);
  }

  private async continueWithContext(source: SessionController, draft: HandoffDraft): Promise<void> {
    await this.perform(async () => {
      if (this.operation) throw new Error('Wait for the current operation to finish.');
      const prepared = await this.prepareHandoffForTransfer(source, draft);
      const previousFocused = this.focusedController;
      const previousId = this.store.data.activeSessionId;
      const permissionMode = source.effectivePermissionMode;
      const controller = this.createController(undefined, permissionMode);
      this.store.data.activeSessionId = undefined;
      this.setFocused(controller);
      try {
        await this.commitHandoffSession(controller, prepared, draft, permissionMode);
      } catch (error) {
        await this.rollbackHandoff(controller, prepared, previousFocused, previousId, draft);
        throw error;
      }
    });
  }

  private async resumeSession(saved: SavedSession): Promise<void> {
    if (this.operation) throw new Error('Wait for the current operation to finish.');
    const existing = this.controllerFor(saved.id);
    if (existing?.isLive) return this.focusSession(saved.id);
    const current = this.current();
    const controller =
      existing ?? (current && !current.isLive ? current : this.createController(saved));
    this.setFocused(controller);
    await controller.connect(false, saved);
  }

  private async focusSession(id: string): Promise<void> {
    const live = this.controllerFor(id);
    await inspectSession(this.store, id);
    this.focusCount++;
    if (live) this.focusedController = live;
    this.browserView.bind(this.focusedController);
    this.publish();
  }

  private async disconnectFocused(): Promise<void> {
    if (this.operation) throw new Error('Wait for the current operation to finish.');
    await this.current()?.disconnect();
  }

  private async retire(id: string): Promise<void> {
    const controller = this.controllerFor(id);
    if (!controller) return;
    if (controller.isLive) await controller.disconnect();
    else this.removeController(controller);
  }

  private async cancelSession(sessionId: string | undefined): Promise<void> {
    if (!sessionId) {
      await this.current()?.cancel();
      return;
    }
    const controller = this.controllerFor(sessionId);
    if (!controller?.isBusy) return;
    await controller.cancel();
  }

  manageStorage(action: () => Promise<void>): Promise<void> {
    return this.idleOperation('storage', async () => {
      await this.view.maintain(action);
      for (const controller of [...this.controllers]) {
        const id = controller.sessionId;
        if (id && !this.store.data.sessions.some((session) => session.id === id)) {
          await controller.disconnect();
          await removeSessionRoots(this.store.directory, controller.slot).catch(() => {});
        }
      }
    });
  }

  async perform(action: () => Promise<void>, clearError = true): Promise<void> {
    if (clearError) this.windowError = '';
    try {
      await action();
    } catch (error) {
      this.windowError = safeError(error);
      this.current()?.setError(this.windowError);
      this.output.appendLine(this.windowError);
      this.publish();
    }
  }

  async connect(fresh = false, selected?: SavedSession): Promise<void> {
    if (fresh) return this.newSession();
    if (selected) return this.resumeSession(selected);
    await this.connectFocused();
  }

  switchSession = () => this.view.switchSession();

  closeBrowser = () => this.current()?.closeBrowser() ?? Promise.resolve();

  async openInBrowser(url?: string): Promise<void> {
    const target = url ?? this.current()?.browserUrl();
    if (!target) throw new Error('No owned browser page is open.');
    await openIntegratedBrowser(target, this.output);
  }

  showBrowser = (): Promise<void> => {
    const controller = this.current();
    if (!controller) throw new Error('Start a session before opening the owned browser.');
    return this.browserView.show(controller);
  };

  showMemories = (): Promise<void> => this.memoryInspector.show();
  configureMemory = (): Promise<void> => this.memoryConfigurator.show();

  toggleDictation(): Promise<void> {
    return this.view.toggleDictation();
  }

  offerMemorySetup = (): Promise<void> => this.memoryConfigurator.offer();

  async preflight(): Promise<void> {
    return this.view.preflight(
      vscode.workspace.getConfiguration('omp').get<string>('executablePath', 'omp'),
      execute,
    );
  }

  async cancel(): Promise<void> {
    await this.cancelSession(undefined);
  }

  async cancelAll(): Promise<void> {
    const results = await Promise.allSettled(
      this.controllers.map((controller) => controller.cancel()),
    );
    const failure = results.find((result) => result.status === 'rejected');
    this.publish();
    await this.closeBrowser();
    if (failure?.status === 'rejected') throw failure.reason;
  }
  async dispose(): Promise<void> {
    await this.view.dispose();
    this.view.chat.dispose();
    this.performance.dispose();
    this.memoryInspector.dispose();
    this.memoryConfigurator.dispose();
    this.browserView.dispose();
    this.operation = { kind: 'shutdown' };
    const results = await Promise.allSettled(
      this.controllers.map((controller) => controller.dispose()),
    );
    this.controllers.length = 0;
    this.focusedController = undefined;
    await this.store.save();
    const failure = results.find((result) => result.status === 'rejected');
    if (failure?.status === 'rejected') throw failure.reason;
  }

  private readonly handlers: RequestHandlers = {
    connect: () => this.connect(),
    disconnect: () => this.disconnectFocused(),
    newSession: () => this.newSession(),
    switchSession: () => this.view.switchSession(),
    cancel: (sessionId) => this.cancelSession(sessionId),
    postModelCatalog: () => this.current()?.postModelCatalog(),
    showBrowser: () => this.showBrowser(),
    memories: () => this.showMemories(),
    selectModelRoute: (value) => this.requireController().selectModelRoute(value),
    prompt: (sessionId, text) => this.promptController(sessionId).prompt(text),
    editPrompt: (id, text) => this.requireController().branchHistory(id, 'before', text, true),
    forkTurn: (id, boundary) => this.requireController().branchHistory(id, boundary),
    retryTurn: (id) => this.requireController().retry(id),
    permissions: async (mode: PermissionMode, confirmed: boolean) => {
      const controller = this.requireController();
      await controller.permissions(mode, confirmed);
      if (controller.sessionId) this.permissionModes.set(controller.sessionId, mode);
    },
    permissionSettings: async () => {
      await vscode.commands.executeCommand(
        'workbench.action.openSettings',
        '@id:omp.permissions.commandRules',
      );
    },
    terminals: () => this.current()?.terminals(),
    config: (id, value) => this.requireController().configure(id, value),
    contextLimit: (tokens) => this.requireController().contextLimit(tokens),
    sessionCommand: (command) => this.requireController().sessionCommand(command),
  };

  snapshot() {
    const controller = this.current();
    if (controller) return controller.snapshot();
    const session = this.view.active();
    return {
      ...connectionPresentation(undefined, session),
      permissions: 'rules',
      busy: Boolean(this.operation),
      connecting: false,
      compacting: false,
      cancellable: false,
      historyChanging: false,
      ...sessionPresentation(session),
      ...this.view.sessionPresentation(),
      contextLimit: { available: false, contextWindow: undefined, options: [] },
      compactionThresholdTokens: undefined,
      compactionThresholdPercent: undefined,
      compactionKeepRecentTokens: undefined,
      compactionReserveTokens: undefined,
      canCompact: false,
      canInspectContext: false,
      speech: this.view.speechPresentation(),
      browserUrl: '',
      host: this.view.hostLabel(),
      workspace: vscode.workspace.workspaceFolders?.[0]?.name ?? '',
      error: this.windowError,
      ...this.view.chat.presentation(),
      ...this.view.contextPresentation(),
      grants: {
        readSession: false,
        tempWriteSession: false,
        writeSession: false,
        commandsSession: false,
        browserSession: false,
        tempRoot: null,
      },
      queued: [],
      queuePaused: false,
      configs: configPresentation(undefined),
      modelRoute: routePresentation(session, '', emptyRouteCatalog(), undefined, 0),
      changes: this.view.changes(),
      diagnostics: this.performance.active(),
      memory: undefined,
    };
  }

  private publish = () => {
    this.view.syncSpeech();
    this.memoryInspector.revalidate();
    this.view.chat.publish();
  };
}
