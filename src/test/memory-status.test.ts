import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryBackendError, memoryPresentation } from '../memory-status.js';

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
      source: 'workspace',
      scope: 'per-project',
      autoRecall: true,
      autoRetain: false,
    }),
    {
      requested: 'off',
      effective: 'mnemopi',
      source: 'workspace',
      available: true,
      scope: 'per-project',
      autoRecall: true,
      autoRetain: false,
      tools,
    },
  );
  assert.deepEqual(memoryPresentation('local', { effective: 'local', source: 'omp' }), {
    requested: 'local',
    effective: 'local',
    source: 'omp',
    available: true,
    tools,
  });
  assert.deepEqual(memoryPresentation('mnemopi', { effective: 'mnemopi', source: 'omp' }), {
    requested: 'mnemopi',
    effective: 'mnemopi',
    source: 'omp',
    available: true,
    tools,
  });
});

test('off is a true disabled state with no claimed memory tools', () => {
  assert.deepEqual(memoryPresentation('off', { effective: 'off', source: 'omp' }), {
    requested: 'off',
    effective: 'off',
    source: 'omp',
    available: false,
    tools: unavailableTools,
  });
});

test('memory presentation never claims an unsupported backend or unexposed tools', () => {
  const remote = memoryPresentation('remote-service', { effective: 'remote-service' });
  assert.equal(remote.available, false);
  assert.deepEqual(remote.tools, unavailableTools);
  assert.equal(memoryPresentation('x'.repeat(100), { effective: 'local' }).requested.length, 32);
});

test('unsupported backends use accurate errors', () => {
  assert.match(memoryBackendError('hindsight')?.message ?? '', /Hindsight/);
  assert.match(memoryBackendError('sharpshooter')?.message ?? '', /Sharpshooter/);
  assert.match(memoryBackendError('remote-service')?.message ?? '', /Unsupported memory backend/);
  assert.equal(memoryBackendError('off'), undefined);
  assert.equal(memoryBackendError('local'), undefined);
  assert.equal(memoryBackendError('mnemopi'), undefined);
});
