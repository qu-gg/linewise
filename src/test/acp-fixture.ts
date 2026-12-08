import type { ContentBlock, SessionConfigOption } from '@agentclientprotocol/sdk';
import type { ClientHandlers, OmpClient as ActualClient } from '../acp.js';
import type { HistoryOperation, HistorySnapshot } from '../history.js';
import { OMP_TESTED_VERSION } from '../omp-version.js';
import { promisify } from 'node:util';
export { promptBlocks, safeError, selectOptions } from '../acp.js';

export const transport = {
  client: undefined as OmpClient | undefined,
  clients: [] as OmpClient[],
  started: undefined as Parameters<ActualClient['start']>[0] | undefined,
  launches: [] as { kind: 'exec' | 'spawn'; executable: string; args: string[] }[],
  onPrompt: async (_blocks: ContentBlock[]) => {},
  onStart: async (_options: Parameters<ActualClient['start']>[0]) => {},
  onCancel: () => {},
  backend: 'local',
  version: OMP_TESTED_VERSION,
  versionError: undefined as Error | undefined,
  configError: undefined as Error | undefined,
  models: undefined as string | undefined,
  modelsError: undefined as Error | undefined,
  nextSessionId: undefined as string | undefined,
  configOptions: undefined as SessionConfigOption[] | undefined,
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
      return { stdout: JSON.stringify({ value: transport.backend }), stderr: '' };
    },
  },
);

export class OmpClient {
  connected = false;
  historyAvailable = false;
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
  async history(
    _operation: HistoryOperation = { action: 'inspect' },
    _sessionId = this.sessionId,
  ): Promise<HistorySnapshot> {
    throw new Error('No native history fixture installed.');
  }
  async fork(): Promise<{ sessionId: string }> {
    throw new Error('No native history fixture installed.');
  }
  async closeSession(_sessionId: string): Promise<void> {}
  async selectSession(sessionId: string): Promise<void> {
    this.sessionId = sessionId;
  }
}
