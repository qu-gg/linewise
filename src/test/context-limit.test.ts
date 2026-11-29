import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CONTEXT_LIMIT_MAX,
  ContextLimitState,
  contextLimitOptions,
  contextLimitSetting,
  formatContextWindow,
  modelContextWindow,
  parseModelCatalog,
} from '../context-limit.js';

const catalog = (models: unknown[]) => JSON.stringify({ models });

test('model catalog parser keeps only selector/window pairs and survives bad data', () => {
  const parsed = parseModelCatalog(
    catalog([
      { selector: 'openrouter/small', contextWindow: 128_000 },
      { selector: 'openrouter/large', contextWindow: 1_048_576, extra: true },
      { selector: '', contextWindow: 128_000 },
      { selector: 'openrouter/zero', contextWindow: 0 },
      { selector: 'openrouter/fraction', contextWindow: 1.5 },
      { selector: 'openrouter/missing' },
      null,
      'model',
    ]),
  );
  assert.deepEqual(parsed, [
    { selector: 'openrouter/small', contextWindow: 128_000 },
    { selector: 'openrouter/large', contextWindow: 1_048_576 },
  ]);
  assert.deepEqual(parseModelCatalog('not json'), []);
  assert.deepEqual(parseModelCatalog('{"models":"none"}'), []);
  assert.deepEqual(parseModelCatalog('[]'), []);
});

test('model mapping accepts the base selector behind an OMP route suffix', () => {
  const models = parseModelCatalog(
    catalog([
      { selector: 'openrouter/deepseek-v4.1-flash', contextWindow: 1_048_576 },
      { selector: 'openrouter/deepseek-v4.1-flash-1017', contextWindow: 1_048_576 },
    ]),
  );
  assert.equal(modelContextWindow(models, 'openrouter/deepseek-v4.1-flash@nebius'), 1_048_576);
  assert.equal(modelContextWindow(models, 'openrouter/deepseek-v4.1-flash-1017'), 1_048_576);
  assert.equal(modelContextWindow(models, 'openrouter/unknown'), undefined);
  assert.equal(modelContextWindow(models, undefined), undefined);
  assert.equal(modelContextWindow(models, '   '), undefined);
});

test('options disable caps above the window and select Max for missing or oversized requests', () => {
  const oversized = contextLimitOptions(200_000, 512_000);
  assert.deepEqual(
    oversized.map(({ value, label, disabled, selected }) => ({ value, label, disabled, selected })),
    [
      { value: 128_000, label: '128K', disabled: false, selected: false },
      { value: 256_000, label: '256K', disabled: true, selected: false },
      { value: 512_000, label: '512K', disabled: true, selected: false },
      { value: CONTEXT_LIMIT_MAX, label: 'Max (200K)', disabled: false, selected: true },
    ],
  );
  for (const requested of [undefined, -1, 200_001]) {
    const selected = contextLimitOptions(200_000, requested).filter((option) => option.selected);
    assert.deepEqual(
      selected.map((option) => option.value),
      [-1],
      `request ${String(requested)}`,
    );
  }
  const small = contextLimitOptions(200_000, 128_000);
  assert.deepEqual(
    small.filter((option) => option.selected).map((option) => option.value),
    [128_000],
  );
  const atWindow = contextLimitOptions(200_000, 200_000);
  assert.deepEqual(
    atWindow.filter((option) => option.selected).map((option) => option.value),
    [-1],
    'an exact non-preset cap maps to Max',
  );
  assert.deepEqual(
    contextLimitOptions(128_000, 128_000)
      .filter((option) => option.selected)
      .map((o) => o.value),
    [128_000],
    'a preset cap keeps its preset selected',
  );
});

test('a stored non-preset request below the cap remains visible and selected', () => {
  const options = contextLimitOptions(200_000, 150_000);
  assert.deepEqual(
    options.map((option) => option.value),
    [128_000, 150_000, 256_000, 512_000, -1],
  );
  assert.deepEqual(
    options.filter((option) => option.selected).map((option) => option.value),
    [150_000],
  );
  assert.equal(options.find((option) => option.value === 150_000)!.label, '150K');
});

test('max labels show the real cap without inventing one', () => {
  assert.equal(formatContextWindow(128_000), '128K');
  assert.equal(formatContextWindow(1_000_000), '1M');
  assert.equal(formatContextWindow(1_048_576), '1,048,576');
  assert.equal(contextLimitOptions(1_048_576, -1).at(-1)!.label, 'Max (1,048,576)');
  const unknown = new ContextLimitState();
  assert.equal(unknown.contextWindow, undefined);
  assert.deepEqual(unknown.presentation(256_000, true), {
    available: false,
    contextWindow: undefined,
    options: [],
  });
  unknown.read(
    catalog([{ selector: 'openrouter/model', contextWindow: 200_000 }]),
    'openrouter/model@route',
  );
  assert.equal(unknown.contextWindow, 200_000);
  assert.equal(unknown.presentation(256_000, false).available, false);
  assert.equal(unknown.presentation(256_000, true).available, true);
  unknown.clear();
  assert.equal(unknown.contextWindow, undefined);
});

test('setting values are Max or exact contract tokens', () => {
  assert.equal(contextLimitSetting(-1), -1);
  assert.equal(contextLimitSetting(128_000), 128_000);
  assert.equal(contextLimitSetting(256_000), 256_000);
  assert.equal(contextLimitSetting(512_000), 512_000);
  for (const value of [0, 1, 15_999, 1_000_001, 256_000.5, Number.NaN])
    assert.throws(() => contextLimitSetting(value), /Context limit must be Max/);
});
