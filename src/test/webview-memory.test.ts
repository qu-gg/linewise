import test from 'node:test';
import assert from 'node:assert/strict';
import { click, dom, element, messages, update } from './webview-setup.js';

const tools = { retain: true, recall: true, memoryEdit: true, reflect: false, learn: false };

test('memory status reports requested backend, scope and availability without a false enabled claim', () => {
  update({
    memory: {
      requested: 'off',
      effective: 'mnemopi',
      source: 'workspace',
      available: true,
      scope: 'per-project',
      autoRecall: true,
      autoRetain: false,
      tools,
    },
  });
  assert.equal(element('.memory-status').textContent, 'Memory: Mnemopi');
  assert.equal(
    element('.memory-status').title,
    'Memory: Mnemopi · requested Off · effective Mnemopi · source workspace policy · per-project · auto-recall on · auto-retain off',
  );
  click('context');
  assert.match(element('.context-details').textContent!, /Memory: Mnemopi/);
  click('context');

  update({
    memory: { requested: 'local', effective: 'local', source: 'omp', available: true, tools },
  });
  assert.equal(element('.memory-status').textContent, 'Memory: Local');
  update({
    memory: { requested: 'mnemopi', effective: 'mnemopi', source: 'omp', available: true, tools },
  });
  assert.equal(element('.memory-status').textContent, 'Memory: Mnemopi');
  messages.length = 0;
  click('memories');
  assert.deepEqual(messages.at(-1), { v: 1, type: 'memories' });
  update({
    memory: {
      requested: 'custom',
      effective: 'local',
      source: 'default',
      available: true,
      scope: 'custom-scope',
      tools,
    },
  });
  assert.equal(element('.memory-status').textContent, 'Memory: Local');
  assert.equal(
    element('.memory-status').title,
    'Memory: Local · requested custom · effective Local · source default · custom-scope',
  );

  update({
    memory: {
      requested: 'remote-service',
      effective: 'remote-service',
      source: 'omp',
      available: false,
      tools: { retain: false, recall: false, memoryEdit: false, reflect: false, learn: false },
    },
  });
  assert.equal(element('.memory-status').textContent, 'Memory: Unavailable');
  assert.equal(
    element('.memory-status').title,
    'OMP memory is unavailable for this session · source OMP config',
  );
  assert.doesNotMatch(element('.memory-status').title, /enabled/);

  update({ connected: false });
  assert.equal(dom.window.document.querySelector('.memory-status'), null);
  update({ connected: true, memory: undefined });
  assert.equal(dom.window.document.querySelector('.memory-status'), null);
});

test('memory status keeps an explicit off state visible', () => {
  update({
    memory: {
      requested: 'off',
      effective: 'off',
      source: 'omp',
      available: false,
      tools: { retain: false, recall: false, memoryEdit: false, reflect: false, learn: false },
    },
  });
  assert.equal(element('.memory-status').textContent, 'Memory: Off');
  assert.equal(
    element('.memory-status').title,
    'Memory is off for this session · source OMP config',
  );
});
