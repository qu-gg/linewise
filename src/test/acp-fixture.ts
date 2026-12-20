import type { ContentBlock, SessionConfigOption } from '@agentclientprotocol/sdk';
import type { ClientHandlers, OmpClient as ActualClient } from '../acp.js';
import type {
  HandoffSeedDetails,
  HandoffSummary,
  HistoryOperation,
  HistorySnapshot,
} from '../history.js';
import type { MemoryOperation } from '../memory-client.js';
import type { MemoryFile, MemoryItem, MemorySuccess } from '../memory-protocol.js';
import { OMP_TESTED_VERSION } from '../omp-version.js';
import { promisify } from 'node:util';
export { safeError, selectOptions } from '../acp.js';
export { promptBlocks } from '../prompt-blocks.js';

export const transport = {
  client: undefined as OmpClient | undefined,
  clients: [] as OmpClient[],
  started: undefined as Parameters<ActualClient['start']>[0] | undefined,
  launches: [] as { kind: 'exec' | 'spawn'; executable: string; args: string[] }[],
  onPrompt: async (_blocks: ContentBlock[]) => {},
  onStart: async (_options: Parameters<ActualClient['start']>[0]) => {},
  onCancel: () => {},
  backend: 'local',
  scope: 'per-project' as const,
  autoRecall: true,
  autoRetain: true,
  version: OMP_TESTED_VERSION,
  versionError: undefined as Error | undefined,
  configError: undefined as Error | undefined,
  models: undefined as string | undefined,
  modelsError: undefined as Error | undefined,
  nextSessionId: undefined as string | undefined,
  configOptions: undefined as SessionConfigOption[] | undefined,
  memoryStatus: { searchable: true, active: true },
  handoffSummary: undefined as (() => Promise<HandoffSummary>) | undefined,
  seedHandoff: undefined as
    ((summary: string, details: HandoffSeedDetails) => Promise<void>) | undefined,
  historyAvailable: undefined as boolean | undefined,
  history: undefined as
    | ((operation: HistoryOperation, sessionId: string | undefined) => Promise<HistorySnapshot>)
    | undefined,
};

export const execFile = Object.assign(
  () => {
    throw new Error('Tests must not launch external processes.');
  },
  {
    [promisify.custom]: async (executable: string, args: string[]) => {
      transport.launches.push({ kind: 'exec', executable, args });
      if (args[0] === '--version') {
        if (transport.versionError) throw transport.versionError;
        return { stdout: transport.version, stderr: '' };
      }
      if (args[0] === 'models' && args[1] === '--json') {
        if (transport.modelsError) throw transport.modelsError;
        return { stdout: transport.models ?? JSON.stringify({ models: [] }), stderr: '' };
      }
      if (transport.configError) throw transport.configError;
      const key =
        args[0] === 'config' && args[1] === 'get'
          ? (args[2] ?? 'memory.backend')
          : 'memory.backend';
      const values: Record<string, unknown> = {
        'mnemopi.scoping': transport.scope,
        'mnemopi.autoRecall': transport.autoRecall,
        'mnemopi.autoRetain': transport.autoRetain,
      };
      const value = Object.hasOwn(values, key) ? values[key] : transport.backend;
      return { stdout: JSON.stringify({ value }), stderr: '' };
    },
  },
);

export const spawn = () => {
  throw new Error('Tests must not launch external processes.');
};

export const memoryRow: MemoryItem = {
  id: 'abc123def456',
  content: 'full memory row',
  source: 'coding-agent-retain',
  timestamp: '2026-12-07T00:00:00Z',
  bank: 'project-bank',
  store: 'working',
};

export class OmpClient {
  connected = false;
  historyAvailable = false;
  memoryAvailable = true;
  started: Parameters<ActualClient['start']>[0] | undefined;
  onPrompt: ((blocks: ContentBlock[]) => Promise<void>) | undefined;
  onCancel: (() => void) | undefined;
  sessionId = transport.nextSessionId ?? 'native-session';
  configOptions: SessionConfigOption[] = transport.configOptions ?? [
    {
      id: 'model',
      name: 'Model',
      type: 'select',
      currentValue: 'github-copilot/gpt-4.1',
      options: [{ name: 'GPT-4.1', value: 'github-copilot/gpt-4.1' }],
    },
  ];
  constructor(
    readonly handlers: ClientHandlers,
    readonly log: (message: string) => void = () => {},
  ) {
    transport.client = this;
    transport.clients.push(this);
  }
  async start(options: Parameters<ActualClient['start']>[0]) {
    await transport.onStart(options);
    this.started = options;
    transport.started = options;
    transport.launches.push({
      kind: 'spawn',
      executable: options.executable,
      args: ['acp', ...options.args],
    });
    this.connected = true;
    if (transport.historyAvailable !== undefined)
      this.historyAvailable = transport.historyAvailable;
  }
  async stop() {
    this.connected = false;
  }
  async cancel() {
    (this.onCancel ?? transport.onCancel)();
  }
  async prompt(blocks: ContentBlock[]) {
    await (this.onPrompt ?? transport.onPrompt)(blocks);
    return { stopReason: 'end_turn' };
  }
  async setConfig(id: string, value: string) {
    this.configOptions.find((option) => option.id === id)!.currentValue = value;
  }
  async memory(operation: MemoryOperation): Promise<MemorySuccess> {
    const id = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const status = {
      backend: 'mnemopi',
      active: transport.memoryStatus.active,
      writable: true,
      searchable: transport.memoryStatus.searchable,
    };
    if (operation.action === 'status') return { id, ok: true, kind: 'status', status };
    if (operation.action === 'search') return { id, ok: true, kind: 'search', items: [memoryRow] };
    if (operation.action === 'inspect') return { id, ok: true, kind: 'inspect', item: memoryRow };
    if (operation.action === 'local')
      return { id, ok: true, kind: 'local', files: [] as MemoryFile[] };
    return { id, ok: true, kind: 'mutation', mutation: { status: 'deleted' } };
  }
  async clearMemory() {}
  async history(
    operation: HistoryOperation = { action: 'inspect' },
    sessionId = this.sessionId,
  ): Promise<HistorySnapshot> {
    if (!transport.history) throw new Error('No native history fixture installed.');
    return transport.history(operation, sessionId);
  }
  async handoffSummary(): Promise<HandoffSummary> {
    if (!transport.handoffSummary) throw new Error('No native handoff summary fixture installed.');
    return transport.handoffSummary();
  }
  async seedHandoff(summary: string, details: HandoffSeedDetails): Promise<HistorySnapshot> {
    if (!transport.seedHandoff) throw new Error('No native handoff seed fixture installed.');
    await transport.seedHandoff(summary, details);
    return { sessionId: this.sessionId ?? 'native-session', leafId: null, entries: [] };
  }
  async fork(): Promise<{ sessionId: string }> {
    throw new Error('No native history fixture installed.');
  }
  async closeSession(_sessionId: string): Promise<void> {}
  async selectSession(sessionId: string): Promise<void> {
    this.sessionId = sessionId;
  }
}
