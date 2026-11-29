import test from 'node:test';
import assert from 'node:assert/strict';
import { dom, element, messages, update } from './webview-setup.js';

const options = [
  { value: 128_000, label: '128K', disabled: false, selected: false },
  { value: 256_000, label: '256K', disabled: true, selected: false },
  { value: 512_000, label: '512K', disabled: true, selected: false },
  { value: -1, label: 'Max (200K)', disabled: false, selected: true },
];

test('context limit selector shows disabled caps, Max label, and sends a typed request', () => {
  update({
    configs: [
      {
        id: 'thinking',
        name: 'Thinking',
        value: 'high',
        options: [{ name: 'High', value: 'high' }],
      },
    ],
    contextLimit: { available: true, contextWindow: 200_000, options },
  });
  const select = element<HTMLSelectElement>('#context-limit');
  assert.equal(select.getAttribute('aria-label'), 'Context limit');
  assert.equal(select.value, '-1');
  assert.deepEqual(
    [...select.options].map((option) => [
      option.value,
      option.textContent,
      option.disabled,
      option.selected,
    ]),
    [
      ['128000', '128K', false, false],
      ['256000', '256K', true, false],
      ['512000', '512K', true, false],
      ['-1', 'Max (200K)', false, true],
    ],
  );
  assert.ok(element('[data-config="thinking"]'));

  select.value = '128000';
  select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  assert.deepEqual(messages.at(-1), { v: 1, type: 'contextLimit', tokens: 128_000 });

  update({ busy: true });
  assert.equal(element<HTMLSelectElement>('#context-limit').disabled, true);
  update({ busy: false });
  assert.equal(element<HTMLSelectElement>('#context-limit').disabled, false);
});

test('context limit is hidden without a known connected model cap', () => {
  update({ contextLimit: { available: true, contextWindow: 200_000, options } });
  assert.ok(element('#context-limit'));
  update({ contextLimit: { available: false, contextWindow: undefined, options: [] } });
  assert.equal(dom.window.document.querySelector('#context-limit'), null);
  update({ connected: false });
  assert.equal(dom.window.document.querySelector('#context-limit'), null);
});
