import test from 'node:test';
import assert from 'node:assert/strict';
import { click, dom, element, messages, update } from './webview-setup.js';

const tools = { retain: true, recall: true, memoryEdit: true, reflect: false, learn: false };

test('memory status reports requested backend, scope and availability without a false enabled claim', () => {
  update({
    memory: {
      requested: 'off',
      effective: 'mnemopi',
      available: true,
      scope: 'per-project',
      autoRecall: true,
      autoRetain: false,
      tools,
    },
  });
  assert.equal(element('.memory-status').textContent, 'Memory: Off');
  assert.equal(
    element('.memory-status').title,
    'Memory: Off · requested Off · effective Mnemopi · per-project · auto-recall on · auto-retain off',
  );
  click('context');
  assert.match(element('.context-details').textContent!, /Memory: Off/);
  click('context');

  update({ memory: { requested: 'local', effective: 'local', available: true, tools } });
  assert.equal(element('.memory-status').textContent, 'Memory: Local');
  update({ memory: { requested: 'mnemopi', effective: 'mnemopi', available: true, tools } });
  assert.equal(element('.memory-status').textContent, 'Memory: Mnemopi');
  messages.length = 0;
  click('memories');
  assert.deepEqual(messages.at(-1), { v: 1, type: 'memories' });
  update({
    memory: {
      requested: 'custom',
      effective: 'local',
      available: true,
      scope: 'custom-scope',
      tools,
    },
  });
  assert.equal(element('.memory-status').textContent, 'Memory: Unknown');
  assert.equal(
    element('.memory-status').title,
    'Memory: Unknown · requested custom · effective Local · custom-scope',
  );

  update({
    memory: {
      requested: 'remote-service',
      effective: 'remote-service',
      available: false,
      tools: { retain: false, recall: false, memoryEdit: false, reflect: false, learn: false },
    },
  });
  assert.equal(element('.memory-status').textContent, 'Memory: Unavailable');
  assert.equal(element('.memory-status').title, 'OMP memory is unavailable for this session');
  assert.doesNotMatch(element('.memory-status').title, /enabled/);

  update({ connected: false });
  assert.equal(dom.window.document.querySelector('.memory-status'), null);
  update({ connected: true, memory: undefined });
  assert.equal(dom.window.document.querySelector('.memory-status'), null);
});
