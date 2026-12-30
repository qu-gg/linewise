import * as vscode from 'vscode';
import path from 'node:path';
import type {
  CreateElicitationRequest,
  CreateElicitationResponse,
  CreateTerminalRequest,
  ReadTextFileRequest,
  RequestPermissionRequest,
  RequestPermissionResponse,
  TerminalOutputRequest,
  TerminalOutputResponse,
  WriteTextFileRequest,
} from '@agentclientprotocol/sdk';
import type { ReviewJournal } from './review.js';
import type { WorkspaceFiles } from './workspace.js';
import type { TerminalManager, TerminalCommand } from './terminal.js';
import { MutationBroker, permissionInput, isReviewedService } from './mutations.js';
import type { Mutation, MutationOrigin } from './mutations.js';
import { checkedPath, checkedReadPath, introducesShebang, SHEBANG_ERROR } from './file-policy.js';
import { commandDecision } from './terminal-policy.js';
import { CommandPermissions, permissionSetting } from './host-permissions.js';
import { delegationRequest } from './delegation-policy.js';
import { executeShell } from './shell.js';
import type { NodeRuntimeMode } from './host-runtime.js';
import { setNodeRuntimeMode } from './runtime-mode.js';
import { createTerminalManager, pickOwnedTerminal } from './host-terminals.js';
import { inspectEditor } from './host-inspect.js';
import { renameWorkspace } from './host-rename.js';
import { codeActionsWorkspace } from './host-code-actions.js';
import { editNotebook } from './host-notebook.js';
import { executeWorkspaceTask } from './host-tasks.js';
import { fetchWeb } from './host-fetch.js';
import { askQuestions } from './host-questions.js';
import type { RequestQuestions } from './questions.js';
import { SessionBrowser } from './browser.js';
import type { BrowserRequest } from './browser-policy.js';
import type { PermissionMode } from './terminal-policy.js';
import type { Provenance } from './review-types.js';
import { browserApproval, commandApproval } from './approval-prompts.js';
import type { RequestApproval } from './approvals.js';
import type { SessionGrants } from './session-grants.js';
import type { MemoryPresentation } from './memory-status.js';
import type { ChildRegistry, ChildEntry } from './child-registry.js';
import type { ToolScope } from './cleanup-recovery.js';
import { readBridged, startChildRegistry, stopChildRegistry, writeBridged } from './host-child.js';
import { approveMemoryWrite } from './host-memory.js';
import { emitToolInput } from './native-tool-input.js';
import { elicitFromHost } from './elicitation.js';
export { toolConfiguration } from './tool-configuration.js';
type ActiveScope = ToolScope & {
  reads: Set<string>;
  publishedToolInputs: Set<string>;
  manager?: TerminalManager;
  broker?: MutationBroker;
  registry?: ChildRegistry;
  abort: AbortController;
};
export class HostTools {
  private scope: ActiveScope | undefined;
  readonly browsers = new SessionBrowser();
  private closing: Promise<void> | undefined;
  private failed = false;
  cleanupCause: unknown;
  private readonly commandPermissions = new CommandPermissions(() => this.assertPermissionIdle());
  constructor(
    private readonly files: Pick<WorkspaceFiles, 'normalize'> &
      Partial<Pick<WorkspaceFiles, 'isDirty' | 'read'>>,
    private readonly journal: Pick<ReviewJournal, 'read' | 'write'> &
      Partial<Pick<ReviewJournal, 'authorizeRead' | 'inspect' | 'delete' | 'move'>>,
    private readonly mutationDirectory?: string,
    private readonly requestApproval: RequestApproval = async () => false,
    private readonly requestQuestions: RequestQuestions = askQuestions,
    private readonly grants?: SessionGrants,
    private readonly onChildren: (turnId: string, children: ChildEntry[]) => void = () => {},
    private readonly memory?: MemoryPresentation,
    private readonly showBrowser?: () => Promise<void>,
    private readonly onToolInput: (
      turnId: string,
      toolCallId: string,
      input: unknown,
    ) => void = () => {},
  ) {}
  begin(scope: ToolScope): void {
    setNodeRuntimeMode(this.nodeRuntime());
    if (this.scope || this.closing || this.failed)
      throw new Error('Previous tool scope has not closed safely.');
    const abort = new AbortController();
    this.scope = {
      ...scope,
      reads: new Set(),
      publishedToolInputs: new Set(),
      abort,
      signal: AbortSignal.any([scope.signal, abort.signal]),
    };
    if (!vscode.workspace.isTrusted) this.grants?.clear();
    this.grants?.bind(scope.sessionId, scope.owner);
  }
  get cleanupFailed(): boolean {
    return this.failed;
  }
  private get privateRoot(): string | undefined {
    return this.mutationDirectory && path.dirname(this.mutationDirectory);
  }
  get permissions(): PermissionMode {
    return this.commandPermissions.value;
  }
  setPermissions(mode: PermissionMode, confirmed = false): void {
    this.commandPermissions.set(mode, confirmed);
  }
  private readonly fetchApproval: RequestApproval = (prompt, signal, valid) =>
    this.permissions === 'all' || this.permissions === 'yolo'
      ? Promise.resolve(valid())
      : this.requestApproval(prompt, signal, valid);
  private assertPermissionIdle(): void {
    if (!vscode.workspace.isTrusted || this.scope || this.closing || this.failed)
      throw new Error(
        'Command permissions cannot change before command cleanup in a trusted workspace.',
      );
  }
  async run<Result>(scope: ToolScope, action: () => Promise<Result>): Promise<Result> {
    this.begin(scope);
    try {
      const active = this.current(scope.sessionId);
      await this.browsers.bind(JSON.stringify([scope.sessionId, scope.owner, scope.cwd]));
      this.assertCurrent(active);
      if (this.mutationDirectory) {
        active.broker = new MutationBroker(
          this.mutationDirectory,
          (mutation, toolCallId, origin) => this.applyNative(active, mutation, toolCallId, origin),
          active.signal,
        );
        await active.broker.start();
      }
      if (this.mutationDirectory)
        await startChildRegistry(active, this.mutationDirectory, this.onChildren);
      const result = await action();
      active.signal.throwIfAborted();
      return result;
    } finally {
      await this.finish(true);
    }
  }
  private current(sessionId: string): ActiveScope {
    const scope = this.scope;
    if (!scope || scope.sessionId !== sessionId || !scope.valid())
      throw new Error('No active prompt owns this tool request.');
    scope.signal.throwIfAborted();
    if (
      !vscode.workspace.isTrusted ||
      !vscode.workspace.workspaceFolders?.some((folder) => folder.uri.fsPath === scope.cwd)
    )
      throw new Error('The trusted workspace root is no longer available.');
    return scope;
  }
  async read(request: ReadTextFileRequest): Promise<string> {
    return readBridged(this.scope, request, this.journal, (id) => this.current(id));
  }
  async write(request: WriteTextFileRequest): Promise<void> {
    await writeBridged(this.scope, request, this.files, this.journal, (id) => this.current(id));
  }
  async create(request: CreateTerminalRequest) {
    const scope = this.current(request.sessionId);
    return this.terminalManager(scope).create(request);
  }
  private terminalManager(scope: ActiveScope): TerminalManager {
    return (scope.manager ??= createTerminalManager(
      scope,
      (command, signal) => this.approve(scope, command, signal),
      () => this.assertCurrent(scope),
      (terminal) => scope.observeTerminal?.(terminal),
    ));
  }
  private nodeRuntime(): NodeRuntimeMode {
    const value = vscode.workspace.getConfiguration('omp').get<string>('shell.nodeRuntime');
    return value === 'host' || value === 'system' ? value : 'auto';
  }
  async pickTerminal(onCancel?: (sessionId: string) => void): Promise<void> {
    const scope = this.current(this.scope?.sessionId ?? '');
    await pickOwnedTerminal(
      this.terminalManager(scope),
      scope.sessionId,
      () => this.assertCurrent(scope),
      scope.signal,
      onCancel?.bind(undefined, scope.sessionId),
    );
  }
  async permission(request: RequestPermissionRequest): Promise<RequestPermissionResponse> {
    const scope = this.current(request.sessionId);
    const input = request.toolCall.rawInput;
    const once = request.options.find((option) => option.kind === 'allow_once');
    if (!once || !input || typeof input !== 'object') return { outcome: { outcome: 'cancelled' } };
    if (delegationRequest.safeParse(input).success) {
      this.assertCurrent(scope);
      return { outcome: { outcome: 'selected', optionId: once.optionId } };
    }
    const value = permissionInput(input as Record<string, unknown>);
    const allowed = await scope.broker?.permit(request.toolCall.toolCallId, value);
    this.assertCurrent(scope);
    return {
      outcome: allowed
        ? { outcome: 'selected', optionId: once.optionId }
        : { outcome: 'cancelled' },
    };
  }
  elicit(request: CreateElicitationRequest): Promise<CreateElicitationResponse> {
    return elicitFromHost((sessionId) => this.current(sessionId), this.requestQuestions, request);
  }
  private assertCurrent(scope: ActiveScope): void {
    if (this.current(scope.sessionId) !== scope)
      throw new Error('Native mutation belongs to a retired prompt.');
  }
  private async applyNative(
    scope: ActiveScope,
    mutation: Mutation,
    toolCallId?: string,
    origin?: MutationOrigin,
  ): Promise<string | null> {
    this.assertCurrent(scope);
    if ('request' in mutation) {
      emitToolInput(
        scope.turnId,
        scope.publishedToolInputs,
        toolCallId,
        mutation,
        origin,
        this.onToolInput,
      );
      const result = await this.nativeService(scope, mutation, toolCallId);
      this.assertCurrent(scope);
      return result;
    }
    if (mutation.op === 'access') return this.authorizeRead(scope, mutation.path);
    const provenance: Provenance = {
      turnId: scope.turnId,
      toolCallId,
      tool: 'edit',
      ...(origin && origin.sessionId !== scope.sessionId
        ? { child: { sessionId: origin.sessionId } }
        : {}),
    };
    const target = await checkedPath(mutation.path, scope.cwd, this.privateRoot);
    if (target !== mutation.path) throw new Error('Native mutation path changed after capture.');
    this.assertCurrent(scope);
    if (mutation.op === 'read') {
      if (!this.journal.inspect) throw new Error('Native mutation journal is unavailable.');
      return this.journal.inspect(target, scope.signal, undefined, scope.owner);
    }
    if (mutation.op === 'write') return this.applyNativeWrite(scope, mutation, target, provenance);
    await this.applyDestructive(scope, mutation, target, provenance);
    return mutation.op === 'delete' ? '' : mutation.content;
  }

  private async applyNativeWrite(
    scope: ActiveScope,
    mutation: Extract<Mutation, { op: 'write' }>,
    target: string,
    provenance: Provenance,
  ): Promise<string> {
    const content = await this.files.normalize(target, mutation.content);
    this.assertCurrent(scope);
    if (introducesShebang(mutation.before, content)) throw new Error(SHEBANG_ERROR);
    if (this.files.isDirty?.(target))
      throw new Error('Save or close the dirty buffer before applying a native edit.');
    await this.journal.write(
      scope.owner,
      target,
      content,
      scope.signal,
      mutation.before,
      provenance,
    );
    return content;
  }

  private async nativeService(
    scope: ActiveScope,
    mutation: Extract<Mutation, { request: unknown }>,
    toolCallId?: string,
  ): Promise<string> {
    const serviceScope = {
      sessionId: scope.sessionId,
      cwd: scope.cwd,
      privateRoot: this.privateRoot,
      signal: scope.signal,
      valid: () => {
        this.assertCurrent(scope);
        return true;
      },
    };
    if (mutation.op === 'fetch')
      return fetchWeb(mutation.request, serviceScope, this.fetchApproval);
    if (mutation.op === 'task')
      return executeWorkspaceTask(mutation.request, serviceScope, this.terminalManager(scope));
    if (isReviewedService(mutation)) {
      const write = async (image: Parameters<Parameters<typeof renameWorkspace>[2]>[0]) => {
        this.assertCurrent(scope);
        await this.journal.write(
          scope.owner,
          image.path,
          image.content,
          scope.signal,
          image.before,
          {
            turnId: scope.turnId,
            toolCallId,
            tool: mutation.op,
          },
        );
      };
      if (mutation.op === 'notebook_edit')
        return editNotebook(mutation.request, serviceScope, write);
      return mutation.op === 'rename'
        ? renameWorkspace(mutation.request, serviceScope, write)
        : codeActionsWorkspace(mutation.request, serviceScope, write);
    }
    if (mutation.op === 'memory')
      return approveMemoryWrite(
        mutation.request,
        this.memory,
        this.permissions,
        this.requestApproval,
        scope.signal,
        () => this.current(scope.sessionId) === scope,
      );
    if (mutation.op === 'questions')
      return this.requestQuestions(mutation.request, scope.signal, serviceScope.valid, toolCallId);
    if (mutation.op === 'browser') return this.browser(scope, mutation.request);
    if (mutation.op === 'editor') return inspectEditor(mutation.request, serviceScope);
    return executeShell(
      this.terminalManager(scope),
      scope.sessionId,
      scope.cwd,
      mutation.request,
      scope.signal,
      toolCallId,
    );
  }

  private async authorizeRead(scope: ActiveScope, captured: string): Promise<null> {
    if (!this.journal.authorizeRead)
      throw new Error('Read authorization is unavailable in this host.');
    if (scope.reads.size >= 256)
      throw new Error(
        'Read approval limit reached (256 paths per prompt). Send another prompt or approve fewer paths.',
      );
    const target = await checkedReadPath(captured, scope.cwd, this.privateRoot);
    if (target !== captured) throw new Error('Read path changed after capture.');
    await this.journal.authorizeRead(target, scope.signal, undefined, scope.owner);
    this.assertCurrent(scope);
    scope.reads.add(target);
    return null;
  }
  private async browser(scope: ActiveScope, request: BrowserRequest): Promise<string> {
    if (request.action === 'show') {
      if (!this.showBrowser) throw new Error('The owned browser view is unavailable in this host.');
      this.assertCurrent(scope);
      await this.showBrowser();
      const url = this.browsers.currentUrl();
      return url
        ? `Owned browser view opened in the active editor group for ${url}.`
        : 'Owned browser view opened in the active editor group; this session has no open page.';
    }
    const config = vscode.workspace
      .getConfiguration('omp')
      .inspect<string>('browser.executablePath');
    const executablePath = config?.globalValue || undefined;
    if (executablePath && !path.isAbsolute(executablePath))
      throw new Error('Configure an absolute user browser executable path.');
    return this.browsers.execute(
      JSON.stringify([scope.sessionId, scope.owner, scope.cwd]),
      request,
      {
        signal: scope.signal,
        executablePath,
        approve: async (request: BrowserRequest, signal) => {
          this.assertCurrent(scope);
          if (this.permissions === 'yolo' || this.grants?.browserAllowed()) return true;
          const approved = await this.requestApproval(
            browserApproval(request, executablePath),
            signal,
            () => this.current(scope.sessionId) === scope,
          );
          this.assertCurrent(scope);
          if (approved === 'browser-session') this.grants?.grantBrowser();
          return approved === 'browser-session' || approved === true || approved === 'allow';
        },
      },
    );
  }

  private async applyDestructive(
    scope: ActiveScope,
    mutation: Extract<Mutation, { op: 'delete' | 'move' }>,
    target: string,
    provenance: Provenance,
  ): Promise<void> {
    if (mutation.op === 'delete') {
      if (!this.journal.delete) throw new Error('Native mutation journal is unavailable.');
      await this.journal.delete(scope.owner, target, scope.signal, mutation.before, provenance);
    } else if (this.journal.move) {
      const destination = await checkedPath(
        mutation.destination,
        scope.cwd,
        this.mutationDirectory && path.dirname(this.mutationDirectory),
      );
      if (destination !== mutation.destination)
        throw new Error('Native mutation path changed after capture.');
      this.assertCurrent(scope);
      if (introducesShebang(mutation.before, mutation.content)) throw new Error(SHEBANG_ERROR);
      await this.journal.move(
        scope.owner,
        target,
        destination,
        scope.signal,
        {
          before: mutation.before,
          after: mutation.content,
        },
        provenance,
      );
    } else throw new Error('Native mutation journal is unavailable.');
  }

  private async approve(
    scope: ActiveScope,
    command: Readonly<TerminalCommand>,
    signal: AbortSignal,
  ): Promise<boolean> {
    if (this.current(scope.sessionId) !== scope) throw new Error('Terminal approval is stale.');
    signal.throwIfAborted();
    const decide = () =>
      commandDecision(
        command,
        this.permissions,
        permissionSetting('commandRules', []),
        permissionSetting('useDefaultRules', true),
        scope.cwd,
      );
    if (this.commandApproved(command, decide, scope.cwd)) return true;
    const approved = await this.requestApproval(
      commandApproval(command),
      signal,
      () => this.current(scope.sessionId) === scope,
    );
    signal.throwIfAborted();
    if (this.current(scope.sessionId) !== scope) throw new Error('Terminal approval is stale.');
    if (decide() === 'deny')
      throw new Error('Command blocked by an OMP user rule or YOLO safety restriction.');
    if (approved === 'commands-session') {
      this.grants?.grantCommands();
      return true;
    }
    return approved === true || approved === 'allow';
  }
  private commandApproved(
    command: Readonly<TerminalCommand>,
    decide: () => ReturnType<typeof commandDecision>,
    cwd: string,
  ): boolean {
    const decision = decide();
    if (decision === 'deny')
      throw new Error('Command blocked by an OMP user rule or YOLO safety restriction.');
    if (decision === 'allow') return true;
    if (!this.grants?.commandsAllowed()) return false;
    const granted = commandDecision(
      command,
      'yolo',
      permissionSetting('commandRules', []),
      permissionSetting('useDefaultRules', true),
      cwd,
    );
    if (granted === 'deny')
      throw new Error('Command blocked by an OMP user rule or YOLO safety restriction.');
    return granted === 'allow';
  }

  private manager(request: TerminalOutputRequest): TerminalManager {
    const manager = this.current(request.sessionId).manager;
    if (!manager) throw new Error('No terminal belongs to this prompt.');
    return manager;
  }

  output(request: TerminalOutputRequest) {
    return this.manager(request).output(request);
  }
  observeOutput(
    request: TerminalOutputRequest,
    listener: (snapshot: TerminalOutputResponse) => void,
  ) {
    return this.manager(request).observeOutput(request, listener);
  }
  waitForExit(request: TerminalOutputRequest) {
    return this.manager(request).waitForExit(request);
  }
  kill(request: TerminalOutputRequest) {
    return this.manager(request).kill(request);
  }
  release(request: TerminalOutputRequest) {
    return this.manager(request).release(request);
  }

  browserUrl(): string | undefined {
    return this.browsers.currentUrl();
  }
  closeBrowser(): Promise<void> {
    this.grants?.revokeBrowser();
    return this.browsers.revoke();
  }

  finish(preserveBrowser = false): Promise<void> {
    if (this.failed)
      return Promise.reject(new Error('Terminal cleanup failed; tool execution remains disabled.'));
    const browser = preserveBrowser ? undefined : this.closeBrowser();
    if (this.closing) return Promise.all([this.closing, browser]).then(() => {});
    const scope = this.scope;
    this.scope = undefined;
    scope?.abort.abort();
    stopChildRegistry(scope);
    this.closing = Promise.all([scope?.manager?.dispose(), browser, scope?.broker?.close()])
      .then(() => {})
      .catch((cause: unknown) => {
        this.failed = true;
        this.cleanupCause = cause;
        throw new Error('Terminal cleanup failed; tool execution remains disabled.', { cause });
      })
      .finally(() => {
        this.closing = undefined;
      });
    return this.closing;
  }
}
