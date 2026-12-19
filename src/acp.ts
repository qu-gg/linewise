import { ClientApp, PROTOCOL_VERSION, RequestError, ndJsonStream } from '@agentclientprotocol/sdk';
import type {
  ClientConnection,
  ContentBlock,
  InitializeResponse,
  ReadTextFileRequest,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionConfigOption,
  SessionNotification,
  WriteTextFileRequest,
} from '@agentclientprotocol/sdk';
import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import path from 'node:path';
import { z } from 'zod';
import {
  exchangeHandoffSeed,
  exchangeHandoffSummary,
  exchangeHistory,
  historyCommand,
} from './history.js';
import type {
  HandoffSeedDetails,
  HandoffSummary,
  HistoryOperation,
  HistorySnapshot,
} from './history.js';
import { exchangeMemory } from './memory-client.js';
import type { MemoryOperation } from './memory-client.js';
import { memoryCommand } from './memory-protocol.js';
import type { MemorySuccess } from './memory-protocol.js';
import type { TerminalManager } from './terminal.js';
import { ompVersionRequirement, supportsOmpVersion } from './omp-version.js';

export interface OmpDeadlines {
  initialize: number;
  session: number;
  history: number;
}

const defaultDeadlines: OmpDeadlines = {
  initialize: 15_000,
  session: 20_000,
  history: 15_000,
};

type DeadlineOptions = {
  cancellationSignal: AbortSignal;
  stopWaitingOnCancel: true;
};

async function withDeadline<Result>(
  label: string,
  timeout: number,
  request: (options: DeadlineOptions) => Promise<Result>,
): Promise<Result> {
  const signal = AbortSignal.timeout(timeout);
  try {
    return await request({ cancellationSignal: signal, stopWaitingOnCancel: true });
  } catch (error) {
    if (!signal.aborted) throw error;
    throw new Error(`OMP ${label} timed out after ${timeout}ms.`, { cause: error });
  }
}

export interface ClientHandlers {
  closed?(): void;
  update(notification: SessionNotification): Promise<void>;
  read(request: ReadTextFileRequest): Promise<string>;
  write(request: WriteTextFileRequest): Promise<void>;
  permission(request: RequestPermissionRequest): Promise<RequestPermissionResponse>;
  terminals?: Pick<TerminalManager, 'create' | 'output' | 'waitForExit' | 'kill' | 'release'>;
}

interface StartOptions {
  executable: string;
  cwd: string;
  args: string[];
  artifacts: string;
  sessionDirectory?: string;
  storage?: string;
  extension?: string;
  sessionId?: string;
  sessionFile?: string;
}

export function safeError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(
    /(?:Bearer\s+\S+|(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]+|(?:access_token|api[_-]?key)\s*[:=]\s*["']?[\w.-]+)/gi,
    '[redacted]',
  );
}

function terminals(handlers: ClientHandlers) {
  if (!handlers.terminals) throw new Error('No approved terminal backend; access denied.');
  return handlers.terminals;
}

async function requestReply<Result>(action: () => Promise<Result> | Result): Promise<Result> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof RequestError || error instanceof z.ZodError) throw error;
    throw RequestError.internalError(undefined, safeError(error));
  }
}

export function createClientApp(handlers: ClientHandlers): ClientApp {
  return new ClientApp({ name: 'vs-omp' })
    .onNotification('session/update', async ({ params }) => {
      await handlers.update(params);
    })
    .onNotification('*', async () => {})
    .onRequest('fs/read_text_file', ({ params }) =>
      requestReply(async () => ({ content: await handlers.read(params) })),
    )
    .onRequest('fs/write_text_file', ({ params }) =>
      requestReply(async () => {
        await handlers.write(params);
        return {};
      }),
    )
    .onRequest('session/request_permission', ({ params }) =>
      requestReply(() => handlers.permission(params)),
    )
    .onRequest('terminal/create', ({ params }) =>
      requestReply(() => terminals(handlers).create(params)),
    )
    .onRequest('terminal/output', ({ params }) =>
      requestReply(() => terminals(handlers).output(params)),
    )
    .onRequest('terminal/wait_for_exit', ({ params }) =>
      requestReply(() => terminals(handlers).waitForExit(params)),
    )
    .onRequest('terminal/kill', ({ params }) =>
      requestReply(() => terminals(handlers).kill(params)),
    )
    .onRequest('terminal/release', ({ params }) =>
      requestReply(() => terminals(handlers).release(params)),
    )
    .onRequest('*', async () => {
      throw RequestError.methodNotFound('Unsupported client operation; access denied.');
    });
}

function assertCompatibleRuntime(info: InitializeResponse): void {
  if (
    info.protocolVersion !== PROTOCOL_VERSION ||
    !supportsOmpVersion(info.agentInfo?.version ?? '')
  ) {
    throw new Error(`This build supports ${ompVersionRequirement()} with ACP v1 only.`);
  }
}

export class OmpClient {
  private child: ChildProcessWithoutNullStreams | undefined;
  private connection: ClientConnection | undefined;
  private exit: Promise<void> | undefined;
  private stopping: Promise<void> | undefined;
  private historyDirectory = '';
  private memoryDirectory = '';
  private running = false;
  private cwd = '';
  historyAvailable = false;
  memoryAvailable = false;
  // ACP protocol handle. OMP may keep a separate durable session id after
  // switchSession resume; memory control validates against the durable id.
  sessionId: string | undefined;
  private durableSessionId: string | undefined;
  configOptions: SessionConfigOption[] = [];
  info: InitializeResponse | undefined;

  get connected(): boolean {
    return Boolean(this.connection && !this.connection.signal.aborted);
  }

  constructor(
    private readonly handlers: ClientHandlers,
    private readonly log: (message: string) => void,
    private readonly deadlines: OmpDeadlines = defaultDeadlines,
  ) {}

  private launch(options: StartOptions): ChildProcessWithoutNullStreams {
    const child = spawn(options.executable, ['acp', ...options.args], {
      cwd: options.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        // Linewise registers a hashline edit tool; OMP otherwise falls back to
        // replace mode for some models, dropping read line numbers and tags.
        PI_EDIT_VARIANT: 'hashline',
        PI_STRICT_EDIT_MODE: '1',
        VS_OMP_ARTIFACTS_ROOT: options.artifacts,
        VS_OMP_SESSION_DIR: options.sessionDirectory ?? options.artifacts,
        ...(options.storage ? { VS_OMP_STORAGE_ROOT: options.storage } : {}),
        ...(options.extension ? { VS_OMP_EXTENSION_ROOT: options.extension } : {}),
        VS_OMP_HISTORY_DIR: this.historyDirectory,
        VS_OMP_MEMORY_DIR: this.memoryDirectory,
      },
    });
    this.child = child;
    this.exit = new Promise((resolve) => {
      child.once('error', () => resolve());
      child.once('exit', () => resolve());
    });
    void this.exit.then(() => {
      if (this.child !== child) return;
      this.connection?.close();
      this.configOptions = [];
      this.historyAvailable = false;
      this.memoryAvailable = false;
      this.handlers.closed?.();
    });
    child.stderr.on('data', (chunk) => {
      this.log(safeError(chunk).slice(0, 4096));
    });
    return child;
  }

  private async openSession(options: StartOptions, connection: ClientConnection): Promise<void> {
    this.sessionId = options.sessionFile ? undefined : options.sessionId;
    this.durableSessionId = this.sessionId;
    const result =
      options.sessionId && !options.sessionFile
        ? await withDeadline('session/load', this.deadlines.session, (deadline) =>
            connection.agent.request(
              'session/load',
              { sessionId: options.sessionId!, cwd: options.cwd, mcpServers: [] },
              deadline,
            ),
          )
        : await withDeadline('session/new', this.deadlines.session, (deadline) =>
            connection.agent.request('session/new', { cwd: options.cwd, mcpServers: [] }, deadline),
          );
    if ('sessionId' in result && typeof result.sessionId === 'string') {
      this.sessionId = result.sessionId;
      this.durableSessionId = result.sessionId;
    }
    this.configOptions = result.configOptions ?? [];
  }

  async start(options: StartOptions): Promise<void> {
    if (this.child || this.stopping) throw new Error('An OMP process is already active.');
    let advertised = () => {};
    const commandsReady = new Promise<void>((resolve) => {
      advertised = resolve;
    });
    this.cwd = options.cwd;
    this.historyDirectory = path.join(options.artifacts, 'control');
    this.memoryDirectory = path.join(options.artifacts, 'control');
    this.historyAvailable = false;
    this.memoryAvailable = false;
    const child = this.launch(options);
    try {
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', resolve);
        child.once('error', reject);
      });
      const streamError = (error: unknown) => {
        this.log(`ACP stdio error: ${safeError(error)}`);
        this.connection?.close();
      };
      child.stdin.on('error', streamError);
      child.stdout.on('error', streamError);
      child.stderr.on('error', streamError);
      const connection = createClientApp({
        ...this.handlers,
        update: async (notification) => {
          if (!notification || typeof notification !== 'object') return;
          const update = notification.update;
          if (!update || typeof update !== 'object' || typeof update.sessionUpdate !== 'string')
            return;
          if (
            update.sessionUpdate === 'available_commands_update' &&
            Array.isArray(update.availableCommands)
          ) {
            this.historyAvailable = update.availableCommands.some(
              (command) => command?.name === historyCommand,
            );
            this.memoryAvailable = update.availableCommands.some(
              (command) => command?.name === memoryCommand,
            );
            advertised();
            notification = {
              ...notification,
              update: {
                ...update,
                availableCommands: update.availableCommands.filter(
                  (command) => command?.name !== historyCommand && command?.name !== memoryCommand,
                ),
              },
            };
          }
          await this.handlers.update(notification);
        },
      }).connect(
        ndJsonStream(
          Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
          Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
        ),
      );
      this.connection = connection;
      this.info = await withDeadline('initialize', this.deadlines.initialize, (deadline) =>
        connection.agent.request(
          'initialize',
          {
            protocolVersion: PROTOCOL_VERSION,
            clientInfo: { name: 'vs-omp', version: '0.0.1' },
            clientCapabilities: {
              fs: { readTextFile: true, writeTextFile: true },
              ...(this.handlers.terminals && process.platform === 'linux'
                ? { terminal: true }
                : {}),
            },
          },
          deadline,
        ),
      );
      assertCompatibleRuntime(this.info);
      await this.openSession(options, connection);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('OMP did not advertise its session commands.')),
          5_000,
        );
        void commandsReady.then(() => {
          clearTimeout(timer);
          resolve();
        });
      });
      if (options.sessionFile) await this.resumeSessionFile(options.sessionFile);
    } catch (error) {
      await this.stop();
      throw error;
    }
  }

  private async resumeSessionFile(fileName: string): Promise<void> {
    const resumed = await this.history({ action: 'resume', fileName });
    await this.selectSession(this.sessionId!);
    this.durableSessionId = resumed.sessionId;
  }

  async prompt(prompt: ContentBlock[], signal?: AbortSignal) {
    if (!this.connection || !this.sessionId) throw new Error('Start an OMP session first.');
    return this.exclusive(() =>
      this.connection!.agent.request(
        'session/prompt',
        { sessionId: this.sessionId!, prompt },
        { cancellationSignal: signal, stopWaitingOnCancel: true },
      ),
    );
  }

  async setConfig(configId: string, value: string): Promise<void> {
    if (!this.connection || !this.sessionId) throw new Error('Start an OMP session first.');
    const result = await this.exclusive(() =>
      this.connection!.agent.request('session/set_config_option', {
        sessionId: this.sessionId!,
        configId,
        value,
      }),
    );
    this.configOptions = result.configOptions;
  }

  private async exclusive<Result>(action: () => Promise<Result>): Promise<Result> {
    if (this.running) throw new Error('Wait for the current OMP operation.');
    this.running = true;
    try {
      return await action();
    } finally {
      this.running = false;
    }
  }

  private historyRequest(sessionId: string, text: string) {
    return withDeadline('history', this.deadlines.history, (deadline) =>
      this.connection!.agent.request(
        'session/prompt',
        { sessionId, prompt: [{ type: 'text', text }] },
        deadline,
      ),
    );
  }

  async history(
    operation: HistoryOperation = { action: 'inspect' },
    sessionId = this.sessionId,
  ): Promise<HistorySnapshot> {
    if (!this.connected || !sessionId || !this.historyAvailable)
      throw new Error('Native history control is unavailable.');
    const snapshot = await this.exclusive(() =>
      exchangeHistory(
        this.historyDirectory,
        (text) => this.historyRequest(sessionId, text),
        operation,
      ),
    );
    if (sessionId === this.sessionId) this.durableSessionId = snapshot.sessionId;
    return snapshot;
  }

  async handoffSummary(): Promise<HandoffSummary> {
    if (!this.connected || !this.sessionId || !this.historyAvailable)
      throw new Error('Native handoff control is unavailable.');
    return this.exclusive(() =>
      exchangeHandoffSummary(this.historyDirectory, (text) =>
        this.historyRequest(this.sessionId!, text),
      ),
    );
  }

  async seedHandoff(summary: string, details: HandoffSeedDetails): Promise<HistorySnapshot> {
    if (!this.connected || !this.sessionId || !this.historyAvailable)
      throw new Error('Native handoff seeding is unavailable.');
    return this.exclusive(() =>
      exchangeHandoffSeed(
        this.historyDirectory,
        (text) => this.historyRequest(this.sessionId!, text),
        { customType: 'vs-omp-handoff', content: summary, details },
      ),
    );
  }

  async memory(operation: MemoryOperation): Promise<MemorySuccess> {
    if (!this.connected || !this.sessionId || !this.memoryAvailable)
      throw new Error('Native memory control is unavailable.');
    return this.exclusive(() =>
      exchangeMemory(
        this.memoryDirectory,
        (text) =>
          withDeadline('memory', this.deadlines.history, (deadline) =>
            this.connection!.agent.request(
              'session/prompt',
              { sessionId: this.sessionId!, prompt: [{ type: 'text', text }] },
              deadline,
            ),
          ),
        this.durableSessionId ?? this.sessionId!,
        operation,
      ),
    );
  }

  async clearMemory(): Promise<void> {
    if (!this.connected || !this.sessionId) throw new Error('Start an OMP session first.');
    const result = await this.exclusive(() =>
      withDeadline('memory', this.deadlines.history, (deadline) =>
        this.connection!.agent.request(
          'session/prompt',
          { sessionId: this.sessionId!, prompt: [{ type: 'text', text: '/memory clear' }] },
          deadline,
        ),
      ),
    );
    if (z.object({ stopReason: z.string() }).parse(result).stopReason !== 'end_turn')
      throw new Error('Memory clear did not complete.');
  }

  async fork() {
    const capabilities = this.info?.agentCapabilities?.sessionCapabilities;
    if (!this.connection || !this.sessionId || !capabilities || !('fork' in capabilities))
      throw new Error('Session forking is unavailable.');
    const result = await this.exclusive(() =>
      withDeadline('session/fork', this.deadlines.session, (deadline) =>
        this.connection!.agent.request(
          'session/fork',
          { sessionId: this.sessionId!, cwd: this.cwd, mcpServers: [] },
          deadline,
        ),
      ),
    );
    const fork = z.object({ sessionId: z.string().min(1) }).parse(result);
    if (fork.sessionId === this.sessionId)
      throw new Error('OMP did not create an independent fork identity.');
    return fork;
  }

  async closeSession(sessionId: string): Promise<void> {
    if (sessionId === this.sessionId) throw new Error('Disconnect to close the active session.');
    await this.exclusive(() => this.connection!.agent.request('session/close', { sessionId }));
  }

  async selectSession(sessionId: string): Promise<void> {
    const result = await this.exclusive(() =>
      withDeadline('session/load', this.deadlines.session, (deadline) =>
        this.connection!.agent.request(
          'session/load',
          { sessionId, cwd: this.cwd, mcpServers: [] },
          deadline,
        ),
      ),
    );
    this.sessionId = sessionId;
    this.durableSessionId = sessionId;
    this.configOptions = result.configOptions ?? [];
  }

  async cancel(): Promise<void> {
    if (this.connection && this.sessionId)
      await this.connection.agent.notify('session/cancel', { sessionId: this.sessionId });
  }

  async stop(immediate = false): Promise<void> {
    if (this.stopping) return this.stopping;
    const child = this.child;
    if (!child) return;
    this.stopping = (async () => {
      child.kill(immediate ? 'SIGKILL' : 'SIGTERM');
      this.connection?.close();
      try {
        child.stdin.end();
      } catch (error) {
        this.log(`ACP stdin close failed: ${safeError(error)}`);
      }
      const timer = setTimeout(() => child.kill('SIGKILL'), 3_000);
      try {
        await this.exit;
      } finally {
        clearTimeout(timer);
        this.child = undefined;
        this.connection = undefined;
        this.sessionId = undefined;
        this.durableSessionId = undefined;
        this.configOptions = [];
        this.historyAvailable = false;
      }
    })();
    try {
      await this.stopping;
    } finally {
      this.stopping = undefined;
    }
  }
}

export function selectOptions(
  option: SessionConfigOption,
): { value: string; name: string; description?: string }[] {
  return option.type === 'select'
    ? option.options
        .flatMap((item) => ('group' in item ? item.options : [item]))
        .map((item) => ({
          value: item.value,
          name: item.name,
          ...(item.description ? { description: item.description } : {}),
        }))
    : [];
}
