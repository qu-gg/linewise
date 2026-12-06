import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryPresentation } from '../memory-status.js';

const tools = { retain: true, recall: true, memoryEdit: true, reflect: false, learn: false };
const unavailableTools = {
  retain: false,
  recall: false,
  memoryEdit: false,
  reflect: false,
  learn: false,
};

test('memory presentation keeps requested and effective backends distinct', () => {
  assert.deepEqual(
    memoryPresentation('off', {
      effective: 'mnemopi',
      scope: 'per-project',
      autoRecall: true,
      autoRetain: false,
    }),
    {
      requested: 'off',
      effective: 'mnemopi',
      available: true,
      scope: 'per-project',
      autoRecall: true,
      autoRetain: false,
      tools,
    },
  );
  assert.deepEqual(memoryPresentation('local', { effective: 'local' }), {
    requested: 'local',
    effective: 'local',
    available: true,
    tools,
  });
  assert.deepEqual(memoryPresentation('mnemopi', { effective: 'mnemopi' }), {
    requested: 'mnemopi',
    effective: 'mnemopi',
    available: true,
    tools,
  });
});

test('memory presentation never claims an unsupported backend or unexposed tools', () => {
  const remote = memoryPresentation('remote-service', { effective: 'remote-service' });
  assert.equal(remote.available, false);
  assert.deepEqual(remote.tools, unavailableTools);
  assert.equal(memoryPresentation('x'.repeat(100), { effective: 'local' }).requested.length, 32);
});
