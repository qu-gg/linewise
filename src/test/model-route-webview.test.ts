import test from 'node:test';
import assert from 'node:assert/strict';
import { dom, messages, update, element, turn } from './webview-setup.js';

const model = {
  id: 'model',
  name: 'Model',
  value: 'openrouter/deepseek/deepseek-v4.1-flash-1017',
  label: 'DeepSeek V4.1 Flash 1017',
  provider: 'openrouter',
};

const routes = [
  { value: 'auto', name: 'Auto (OpenRouter)', description: 'OpenRouter default routing' },
  {
    value: 'optimal',
    name: 'Optimal',
    description: 'BaseTen · 60.0 tok/s · $2.00/M output',
  },
  { value: 'baseten', name: 'BaseTen', description: 'baseten' },
  { value: 'baseten/fast', name: 'BaseTen (fast)', description: 'baseten/fast' },
  { value: 'nebius/fp4', name: 'Nebius (fp4)', description: 'nebius/fp4' },
];

test('new-chat route picker renders providers and sends the selected pin', () => {
  update({
    configs: [model],
    modelRoute: {
      visible: true,
      value: 'auto',
      options: routes,
      loading: false,
      error: '',
    },
  });
  const select = element<HTMLSelectElement>('#model-route');
  assert.equal(select.getAttribute('aria-label'), 'OpenRouter provider');
  assert.equal(select.value, 'auto');
  assert.deepEqual(
    [...select.options].map((option) => option.value),
    ['auto', 'optimal', 'baseten', 'baseten/fast', 'nebius/fp4'],
  );
  assert.match(select.title, /OpenRouter default routing/);
  assert.equal(select.getAttribute('aria-describedby'), null);
  assert.equal(dom.window.document.querySelector('#model-route-notice'), null);
  select.value = 'optimal';
  select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  assert.deepEqual(messages.at(-1), { v: 1, type: 'modelRoute', value: 'optimal' });
  select.value = 'baseten/fast';
  select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  assert.deepEqual(messages.at(-1), { v: 1, type: 'modelRoute', value: 'baseten/fast' });

  update({
    modelRoute: {
      visible: true,
      value: 'baseten/fast',
      options: routes,
      loading: false,
      error: '',
    },
  });
  assert.match(element('#model-picker').textContent!, /via BaseTen \(fast\)/);
  assert.equal(element('#model-route').getAttribute('title'), 'baseten/fast');
});

test('provider options show compact metrics while the selected route keeps provider identity', () => {
  const labeled = [
    routes[0],
    routes[1],
    {
      value: 'baseten/fast',
      name: 'BaseTen (fast)',
      label: 'BaseTen (fast) · 60.0 tok/s · $2.00/M output · fp8',
      description:
        '30m p50 output throughput: 60.0 tok/s · completion price: $2.00/M output · quantization: fp8 · endpoint: baseten/fast',
    },
    {
      value: 'nebius/fp4',
      name: 'Nebius (fp4)',
      label: 'Nebius (fp4) · $0.55/M output',
      description:
        '30m p50 output throughput: not reported · completion price: $0.55/M output · endpoint: nebius/fp4',
    },
  ];
  update({
    configs: [model],
    modelRoute: { visible: true, value: 'auto', options: labeled, loading: false, error: '' },
  });
  const select = element<HTMLSelectElement>('#model-route');
  const baseten = [...select.options].find((option) => option.value === 'baseten/fast');
  assert.ok(baseten);
  assert.equal(baseten.textContent, 'BaseTen (fast) · 60.0 tok/s · $2.00/M output · fp8');
  assert.match(baseten.title, /30m p50 output throughput: 60\.0 tok\/s/);
  assert.match(baseten.title, /endpoint: baseten\/fast/);
  assert.equal(
    [...select.options].find((option) => option.value === 'nebius/fp4')?.textContent,
    'Nebius (fp4) · $0.55/M output',
  );

  update({
    modelRoute: {
      visible: true,
      value: 'baseten/fast',
      options: labeled,
      loading: false,
      error: '',
    },
  });
  assert.match(element('#model-picker').textContent!, /via BaseTen \(fast\)/);
  assert.doesNotMatch(element('#model-picker').textContent!, /tok\/s|\/M output|fp8/);
  assert.match(element('#model-route').getAttribute('title')!, /endpoint: baseten\/fast/);
});

test('provider labels and titles escape reported text', () => {
  update({
    configs: [model],
    modelRoute: {
      visible: true,
      value: 'auto',
      options: [
        routes[0],
        {
          value: 'safe',
          name: 'Safe',
          label: 'Safe · <img src=x onerror=bad()> · fp8',
          description: '30m p50 output throughput: 12.0 tok/s · <script>alert(1)</script>',
        },
      ],
      loading: false,
      error: '',
    },
  });
  const option = [...element<HTMLSelectElement>('#model-route').options].find(
    (candidate) => candidate.value === 'safe',
  );
  assert.ok(option);
  assert.equal(option.textContent, 'Safe · <img src=x onerror=bad()> · fp8');
  assert.equal(option.title, '30m p50 output throughput: 12.0 tok/s · <script>alert(1)</script>');
  assert.equal(dom.window.document.querySelector('#model-route img'), null);
  assert.equal(dom.window.document.querySelector('#model-route script'), null);
});

test('Optimal is disabled when no provider metrics are available', () => {
  update({
    configs: [model],
    modelRoute: {
      visible: true,
      value: 'auto',
      options: [
        routes[0],
        {
          value: 'optimal',
          name: 'Optimal',
          description: 'No endpoint reports both 30-minute throughput and completion price.',
          disabled: true,
        },
        routes[2],
      ],
      loading: false,
      error: '',
    },
  });
  const select = element<HTMLSelectElement>('#model-route');
  const optimal = [...select.options].find((option) => option.value === 'optimal');
  assert.ok(optimal);
  assert.equal(optimal.disabled, true);
  assert.match(optimal.title, /No endpoint reports both/);
  assert.equal(select.value, 'auto');
  assert.equal(select.getAttribute('aria-describedby'), null);
  assert.equal(dom.window.document.querySelector('#model-route-notice'), null);
});

test('a refresh reset notice keeps Auto selected and reports the reset once', () => {
  update({
    configs: [model],
    modelRoute: {
      visible: true,
      value: 'auto',
      options: [
        routes[0],
        {
          value: 'optimal',
          name: 'Optimal',
          description: 'No endpoint reports both 30-minute throughput and completion price.',
          disabled: true,
        },
        routes[2],
      ],
      loading: false,
      error: '',
      notice: 'Optimal became unavailable; switched to Auto.',
    },
  });
  const select = element<HTMLSelectElement>('#model-route');
  assert.equal(select.value, 'auto');
  assert.equal(select.getAttribute('aria-describedby'), null);
  assert.match(element('#model-route-notice').textContent!, /switched to Auto/);
  assert.equal([...select.options].find((option) => option.value === 'optimal')!.disabled, true);
  update({
    modelRoute: {
      visible: true,
      value: 'auto',
      options: routes,
      loading: false,
      error: '',
      notice: '',
    },
  });
  assert.equal(dom.window.document.querySelector('#model-route-notice'), null);
});

test('route picker is disabled while working and hidden when provider lookup fails', () => {
  update({
    configs: [model],
    busy: true,
    modelRoute: {
      visible: true,
      value: 'auto',
      options: routes,
      loading: false,
      error: '',
    },
  });
  assert.equal(element<HTMLSelectElement>('#model-route').disabled, true);
  update({
    busy: false,
    modelRoute: {
      visible: false,
      value: 'auto',
      options: [],
      loading: false,
      error: 'OpenRouter provider list is unavailable (503).',
    },
  });
  assert.equal(dom.window.document.querySelector('#model-route'), null);
  assert.equal(element('#model-picker').textContent!.includes('via'), false);
});

test('an applied route stays visible on the model control after the first turn', () => {
  update({
    configs: [{ ...model, route: { provider: 'baseten', label: 'Optimal · BaseTen' } }],
    turns: [turn()],
    modelRoute: { visible: false, value: 'auto', options: [], loading: false, error: '' },
  });
  assert.match(element('#model-picker').textContent!, /via Optimal · BaseTen/);
  assert.equal(dom.window.document.querySelector('#model-route'), null);
});
