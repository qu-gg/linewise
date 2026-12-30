import assert from 'node:assert/strict';
import test from 'node:test';
import type { SessionNotification } from '@agentclientprotocol/sdk';
import type { OmpClient } from '../acp.js';
import {
  applyNotification,
  applyRetryNotification,
  configPresentation,
} from '../session-presentation.js';
import type { SavedSession, Turn } from '../state.js';

function modelOption(currentValue: string) {
  return {
    type: 'select' as const,
    id: 'model',
    name: 'Model',
    currentValue,
    options: [{ value: currentValue, name: currentValue }],
  };
}

function fixture() {
  const client = {
    sessionId: 'parent',
    configOptions: [modelOption('parent-model')],
  } as unknown as OmpClient;
  const session = {
    id: 'parent',
    root: 'file:///workspace',
    label: 'workspace',
    turns: [],
    usage: { used: 10, size: 100 },
  } satisfies SavedSession;
  const current: Turn = {
    id: 'turn',
    prompt: 'parent prompt',
    status: 'running',
    startedAt: 1,
    blocks: [{ id: 'text:parent', kind: 'text', text: 'parent answer', receivedAt: 2 }],
  };
  return { client, session, current };
}

test('foreign session updates are dropped before mutating the parent turn or usage', () => {
  const { client, session, current } = fixture();
  const foreign = (update: SessionNotification['update']): SessionNotification => ({
    sessionId: 'child',
    update,
  });
  const commands = applyNotification(
    client,
    session,
    current,
    foreign({
      sessionUpdate: 'config_option_update',
      configOptions: [modelOption('child-model')],
    }),
    ['status'],
    false,
  );
  assert.deepEqual(commands, ['status']);
  assert.deepEqual(client.configOptions, [modelOption('parent-model')]);

  applyNotification(
    client,
    session,
    current,
    foreign({ sessionUpdate: 'usage_update', used: 99, size: 100 }),
    commands,
    false,
  );
  assert.deepEqual(session.usage, { used: 10, size: 100 });

  applyNotification(
    client,
    session,
    current,
    foreign({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: ' child answer' },
    }),
    commands,
    false,
  );
  assert.deepEqual(
    current.blocks.map((block) => block.text),
    ['parent answer'],
  );
});

test('the current ACP session still applies its own updates', () => {
  const { client, session, current } = fixture();
  applyNotification(
    client,
    session,
    current,
    {
      sessionId: 'parent',
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: ' continued' },
      },
    },
    [],
    false,
  );
  assert.equal(current.blocks[0]!.text, 'parent answer continued');
});

test('mode updates and config presentation expose the selected ACP mode', () => {
  const { client, session, current } = fixture();
  client.configOptions = [
    {
      type: 'select',
      id: 'mode',
      name: 'Mode',
      currentValue: 'default',
      options: [
        { value: 'default', name: 'Default' },
        { value: 'plan', name: 'Plan' },
      ],
    },
    ...client.configOptions,
  ];
  applyNotification(
    client,
    session,
    current,
    {
      sessionId: 'parent',
      update: { sessionUpdate: 'current_mode_update', currentModeId: 'plan' },
    },
    [],
    false,
  );
  assert.equal(client.configOptions.find((option) => option.id === 'mode')?.currentValue, 'plan');
  assert.deepEqual(
    configPresentation(client).map((config) => config.id),
    ['mode', 'model'],
  );
  applyNotification(
    client,
    session,
    current,
    {
      sessionId: 'parent',
      update: { sessionUpdate: 'current_mode_update', currentModeId: 42 },
    } as never,
    [],
    false,
  );
  assert.equal(client.configOptions.find((option) => option.id === 'mode')?.currentValue, 'plan');
});

test('retry notifications apply only to an active turn', () => {
  const { current } = fixture();
  assert.equal(applyRetryNotification(undefined, { type: 'start', params: {} }), false);
  assert.equal(applyRetryNotification(current, { type: 'start', params: {} }), true);
  assert.equal(current.blocks.find((block) => block.id === 'retry')?.kind, 'note');
});
