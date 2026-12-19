import {
  AgentApp,
  PROTOCOL_VERSION,
  RequestError,
  ndJsonStream,
} from '@agentclientprotocol/sdk/unstable';
import type { SessionConfigOption } from '@agentclientprotocol/sdk/unstable';
import { Readable, Writable } from 'node:stream';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import path from 'node:path';
import installHistory, { historyCommand } from '../history.js';
import type { HistoryApi } from '../history.js';
import { writeMemoryResponse } from '../memory-client.js';
import { memoryCommand } from '../memory-protocol.js';
import { OMP_TESTED_VERSION } from '../omp-version.js';

const branchEntries: Array<{
  id: string;
  parentId: string | null;
  type: string;
  method?: string;
  summary?: string;
  customType?: string;
  content?: unknown;
  details?: unknown;
}> = [];
if (process.argv.includes('--handoff-fixture'))
  branchEntries.push({
    id: 'handoff-compaction',
    parentId: null,
    type: 'compaction',
    method: 'handoff',
    summary: '## Goal\nFixture handoff.',
  });
let history!: Parameters<HistoryApi['registerCommand']>[1]['handler'];
installHistory({
  registerCommand: (_name, command) => {
    history = command.handler;
  },
  appendEntry: () => {},
  sendMessage: (message) => {
    branchEntries.push({
      id: `seed-${branchEntries.length}`,
      parentId: branchEntries.at(-1)?.id ?? null,
      type: 'custom_message',
      customType: message.customType,
      content: message.content,
      details: message.details,
    });
  },
});
let release = () => {};
const memoryRow = {
  id: 'abc123def456',
  content: 'full memory row',
  source: 'coding-agent-retain',
  timestamp: '2026-12-07T00:00:00Z',
  importance: 0.75,
  veracity: 'tool',
  memoryType: 'fact',
  sessionId: 'native',
  bank: 'project-bank',
  store: 'working',
} as const;
async function answerMemory(text: string): Promise<void> {
  const id = text.split(' ')[1]!;
  const directory = process.env.VS_OMP_MEMORY_DIR!;
  const request = JSON.parse(
    await readFile(path.join(directory, `memory-request-${id}.json`), 'utf8'),
  ) as { action: string; sessionId?: string };
  if (process.argv.includes('--durable-memory-session') && request.sessionId !== 'durable') {
    await writeMemoryResponse(directory, id, {
      id,
      ok: false,
      error: 'Memory request belongs to a stale session.',
    });
    return;
  }
  const status = { backend: 'mnemopi', active: true, writable: true, searchable: true };
  const body =
    request.action === 'status'
      ? { id, ok: true, kind: 'status', status }
      : request.action === 'search'
        ? { id, ok: true, kind: 'search', items: [memoryRow] }
        : request.action === 'inspect'
          ? { id, ok: true, kind: 'inspect', item: memoryRow }
          : request.action === 'local'
            ? { id, ok: true, kind: 'local', files: [] }
            : { id, ok: true, kind: 'mutation', mutation: { status: 'deleted' } };
  await writeMemoryResponse(directory, id, body);
}
const options: SessionConfigOption[] = [
  {
    id: 'model',
    name: 'Model',
    type: 'select',
    currentValue: 'first',
    options: [
      { name: 'First', value: 'first' },
      { name: 'Second', value: 'second' },
    ],
  },
];
const app = new AgentApp()
  .onRequest('initialize', async () => {
    assert.equal(process.env.PI_EDIT_VARIANT, 'hashline');
    assert.equal(process.env.PI_STRICT_EDIT_MODE, '1');
    if (process.argv.includes('--unauthenticated'))
      throw RequestError.authRequired(undefined, 'Run omp and /login github-copilot.');
    if (process.argv.includes('--hang-initialize')) await new Promise<never>(() => {});
    return {
      protocolVersion: PROTOCOL_VERSION,
      agentInfo: {
        name: 'unit-fixture',
        version: process.argv.includes('--bad-version') ? 'wrong' : OMP_TESTED_VERSION,
      },
      agentCapabilities: { sessionCapabilities: { fork: {} } },
      authMethods: [],
    };
  })
  .onRequest('session/new', async ({ params, client }) => {
    assert.deepEqual(params.mcpServers, []);
    if (process.argv.includes('--hang-session-new')) await new Promise<never>(() => {});
    await client.notify('session/update', {
      sessionId: 'native',
      update: {
        sessionUpdate: 'available_commands_update',
        availableCommands: [
          { name: historyCommand, description: 'Private history' },
          { name: memoryCommand, description: 'Private memory' },
          { name: 'context', description: 'Context' },
        ],
      },
    });
    process.stderr.write('Bearer fixture-token ghp_fixtureTOKEN12345\n');
    return { sessionId: 'native', configOptions: options };
  })
  .onRequest('session/load', async ({ params, client }) => {
    assert.deepEqual(params.mcpServers, []);
    await client.notify('session/update', {
      sessionId: params.sessionId,
      update: {
        sessionUpdate: 'available_commands_update',
        availableCommands: [
          { name: historyCommand, description: 'Private history' },
          { name: memoryCommand, description: 'Private memory' },
        ],
      },
    });
    return { configOptions: options };
  })
  .onRequest('session/prompt', async ({ params, client }) => {
    const text = params.prompt[0]?.type === 'text' ? params.prompt[0].text : '';
    if (text === 'malformed') process.stdout.write('{invalid ACP frame}\n');
    if (text === 'oversized') process.stdout.write('x'.repeat(32 * 1024 * 1024 + 1) + '\n');
    if (text === 'exit') process.exit(19);
    if (text.startsWith(`/${historyCommand} `)) {
      if (process.argv.includes('--hang-history')) await new Promise<never>(() => {});
      await history(text.split(' ')[1]!, {
        isIdle: () => true,
        navigateTree: async () => ({ cancelled: false }),
        switchSession: async () => ({ cancelled: false }),
        sessionManager: {
          getSessionId: () => 'durable',
          getLeafId: () => null,
          getBranch: () => branchEntries,
          getSessionFile: () => path.join(process.env.VS_OMP_ARTIFACTS_ROOT!, 'fixture.jsonl'),
        },
      });
    } else if (text.startsWith(`/${memoryCommand} `)) {
      await answerMemory(text);
    } else if (text === '/memory clear') {
      if (process.argv.includes('--memory-clear-cancelled')) return { stopReason: 'cancelled' };
    } else if (text === 'wait') {
      const waiting = new Promise<void>((resolve) => {
        release = resolve;
      });
      await client.notify('session/update', {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'waiting' },
        },
      });
      await waiting;
      return { stopReason: 'cancelled' };
    }
    return { stopReason: 'end_turn' };
  })
  .onRequest('session/set_config_option', ({ params }) => {
    options[0]!.currentValue = String(params.value);
    return { configOptions: options };
  })
  .onRequest('session/fork', () => ({
    sessionId: process.argv.includes('--same-fork') ? 'native' : 'forked',
  }))
  .onRequest('session/close', () => ({}))
  .onNotification('session/cancel', () => {
    release();
  });

app.connect(
  ndJsonStream(
    Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
    Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
  ),
);
process.stdin.on('end', () => process.exit(0));
