import test from 'node:test';
import assert from 'node:assert/strict';
import type { SessionNotification } from '@agentclientprotocol/sdk';
import type { OmpClient } from '../acp.js';
import { applyNotification } from '../session-presentation.js';
import type { SavedSession, Turn } from '../state.js';
import { applyToolInput, updateTurn } from '../session-updates.js';

const client = { sessionId: 'session', configOptions: [] } as unknown as OmpClient;
const session = { id: 'session', turns: [] } as unknown as SavedSession;

function turn(): Turn {
  return { id: 'turn', prompt: 'test', startedAt: 1, status: 'running', blocks: [] };
}

test('malformed session notifications are ignored without mutating the turn', () => {
  const current = turn();
  const malformed = [
    null,
    { sessionId: 'session', update: null },
    { sessionId: 'session', update: { sessionUpdate: 'agent_message_chunk', content: null } },
    {
      sessionId: 'session',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 42 } },
    },
    { sessionId: 'session', update: { sessionUpdate: 'plan', entries: 'not-an-array' } },
    {
      sessionId: 'session',
      update: { sessionUpdate: 'plan', entries: [{ content: 1, status: 'pending' }] },
    },
    { sessionId: 'session', update: { sessionUpdate: 'tool_call', content: [] } },
    {
      sessionId: 'session',
      update: { sessionUpdate: 'tool_call', toolCallId: 'tool', content: {} },
    },
    { sessionId: 'session', update: { sessionUpdate: 'compaction_update', summary: {} } },
    {
      sessionId: 'session',
      update: { sessionUpdate: 'config_option_update', configOptions: 'no' },
    },
    {
      sessionId: 'session',
      update: { sessionUpdate: 'available_commands_update', availableCommands: 'no' },
    },
  ];
  for (const notification of malformed) {
    const commands = applyNotification(
      client,
      session,
      current,
      notification as SessionNotification,
      ['context'],
      false,
    );
    assert.deepEqual(commands, ['context']);
  }
  assert.deepEqual(current.blocks, []);
  assert.deepEqual(client.configOptions, []);
  assert.equal(current.revision, undefined);
});

test('circular tool input is ignored instead of escaping the update handler', () => {
  const current = turn();
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  updateTurn(
    current,
    { sessionUpdate: 'tool_call', toolCallId: 'tool', title: 'Tool', rawInput: circular },
    [],
  );
  assert.equal(current.blocks[0]!.input, undefined);
});

test('valid tool and plan updates bump the revision so live patches carry them', () => {
  const current = turn();
  updateTurn(
    current,
    { sessionUpdate: 'tool_call', toolCallId: 'read', title: 'Read', status: 'in_progress' },
    [],
  );
  assert.equal(typeof current.blocks[0]!.receivedAt, 'number');
  const started = current.revision;
  assert.equal(typeof started, 'number');
  updateTurn(
    current,
    { sessionUpdate: 'tool_call_update', toolCallId: 'read', status: 'completed' },
    [],
  );
  assert.ok((current.revision ?? 0) > (started ?? 0));
  updateTurn(
    current,
    {
      sessionUpdate: 'plan',
      entries: [{ content: 'step', status: 'completed', priority: 'medium' }],
    },
    [],
  );
  assert.ok((current.revision ?? 0) > (started ?? 0) + 1);
  assert.equal(current.blocks.find((block) => block.id === 'read')?.status, 'completed');
});

test('native tool input populates a block without resetting status or title', () => {
  const current = turn();
  applyToolInput(current, 'bash', { command: 'echo hi' });
  assert.equal(current.blocks[0]!.command, 'echo hi');
  assert.equal(current.blocks[0]!.status, undefined);
  updateTurn(
    current,
    { sessionUpdate: 'tool_call', toolCallId: 'bash', title: 'bash', status: 'in_progress' },
    [],
  );
  const revision = current.revision ?? 0;
  applyToolInput(current, 'bash', { command: 'echo hi' });
  assert.equal(current.blocks.length, 1);
  assert.equal(current.blocks[0]!.title, 'bash');
  assert.equal(current.blocks[0]!.status, 'in_progress');
  assert.equal(current.blocks[0]!.command, 'echo hi');
  assert.ok((current.revision ?? 0) > revision);
});

test('native bash control input labels the job when there is no command', () => {
  const current = turn();
  applyToolInput(current, 'bash', {
    action: 'wait',
    jobId: '12345678-1234-1234-1234-123456789abc',
    waitMs: 10000,
  });
  assert.equal(current.blocks[0]!.command, 'wait job 12345678');
  assert.match(current.blocks[0]!.input!, /"jobId": "12345678-/);
});

test('native tool input is bounded before it enters a block', () => {
  const current = turn();
  applyToolInput(current, 'bash', { command: 'x'.repeat(20_000) });
  assert.equal(current.blocks[0]!.command?.length, 16_000);
});
