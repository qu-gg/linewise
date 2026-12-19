import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  COMPACTION_KEEP_RECENT_KEY,
  COMPACTION_PERCENT_KEY,
  COMPACTION_RESERVE_KEY,
  COMPACTION_THRESHOLD_KEY,
  COMPACTION_THRESHOLD_SETTING,
  CompactionPolicyState,
  CompactionThresholdState,
  DEFAULT_COMPACTION_THRESHOLD_TOKENS,
  MAX_COMPACTION_THRESHOLD_TOKENS,
  MIN_COMPACTION_THRESHOLD_TOKENS,
  compactionPolicyConfig,
  compactionThresholdConfig,
  parseCompactionLimit,
  parseCompactionPercent,
  parseCompactionThreshold,
} from '../compaction-settings.js';

test('compaction threshold parser accepts only exact whole tokens in the documented range', () => {
  const rejected = [
    undefined,
    null,
    DEFAULT_COMPACTION_THRESHOLD_TOKENS,
    0,
    -16000,
    MIN_COMPACTION_THRESHOLD_TOKENS - 1,
    MAX_COMPACTION_THRESHOLD_TOKENS + 1,
    256000.5,
    0.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    '256000',
    true,
    {},
    [256000],
  ];
  for (const value of rejected)
    assert.equal(parseCompactionThreshold(value), undefined, `accepted ${String(value)}`);
  for (const value of [
    MIN_COMPACTION_THRESHOLD_TOKENS,
    256000,
    512000,
    MAX_COMPACTION_THRESHOLD_TOKENS,
  ])
    assert.equal(parseCompactionThreshold(value), value);
});

test('compaction config omits the OMP default and preserves exact requested values', () => {
  for (const value of [undefined, -1, 0, 15999, 1000001, 1.5, Number.NaN])
    assert.equal(compactionThresholdConfig(value), undefined, `emitted ${String(value)}`);
  assert.deepEqual(compactionThresholdConfig(256000), { compaction: { thresholdTokens: 256000 } });
  assert.deepEqual(compactionThresholdConfig(512000), { compaction: { thresholdTokens: 512000 } });
});

test('threshold state retains the connect-time value until explicitly cleared', () => {
  let configured: unknown = 256000;
  let reads = 0;
  const configuration = {
    get<T>(key: string, fallback: T): T {
      assert.equal(key, COMPACTION_THRESHOLD_KEY);
      reads += 1;
      return (configured === undefined ? fallback : configured) as T;
    },
  };
  const state = new CompactionThresholdState();
  assert.equal(state.value, undefined);

  assert.equal(state.read(configuration), 256000);
  configured = 512000;
  assert.equal(state.value, 256000);
  assert.equal(reads, 1);
  assert.equal(state.read(configuration), 512000);

  configured = 15999;
  assert.equal(state.read(configuration), undefined);
  configured = undefined;
  assert.equal(state.read(configuration), undefined);

  state.clear();
  assert.equal(state.value, undefined);
});

test('manifest keeps the threshold machine-scoped with documented presets', async () => {
  const manifest = JSON.parse(
    await readFile(new URL('../../package.json', import.meta.url), 'utf8'),
  );
  const setting = manifest.contributes.configuration.properties[COMPACTION_THRESHOLD_SETTING];
  assert.equal(COMPACTION_THRESHOLD_SETTING, 'omp.context.compactionThresholdTokens');
  assert.equal(setting.type, 'number');
  assert.equal(setting.default, DEFAULT_COMPACTION_THRESHOLD_TOKENS);
  assert.equal(setting.scope, 'machine');
  assert.match(setting.markdownDescription, /256000/);
  assert.match(setting.markdownDescription, /512000/);
  for (const [key, label] of [
    [COMPACTION_PERCENT_KEY, 'percentage'],
    [COMPACTION_KEEP_RECENT_KEY, 'recent-history'],
    [COMPACTION_RESERVE_KEY, 'reserve'],
  ] as const) {
    const entry = manifest.contributes.configuration.properties[`omp.${key}`];
    assert.equal(entry.type, 'number');
    assert.equal(entry.default, -1);
    assert.equal(entry.scope, 'machine');
    assert.match(entry.markdownDescription, new RegExp(label, 'i'));
  }
});

test('compaction policy disables mid-turn compaction and accepts percentage and recent/reserve budgets without contradictory knobs', () => {
  for (const value of [undefined, 0, 100, 1.5, Number.NaN, '80'])
    assert.equal(parseCompactionPercent(value), undefined, `accepted ${String(value)}`);
  assert.equal(parseCompactionPercent(80), 80);
  for (const value of [undefined, 0, 999, 1000001, 1.5, Number.NaN])
    assert.equal(parseCompactionLimit(value), undefined, `accepted ${String(value)}`);
  assert.equal(parseCompactionLimit(1000), 1000);
  assert.equal(parseCompactionLimit(1_000_000), 1_000_000);
  assert.deepEqual(compactionPolicyConfig({}), { compaction: { midTurnEnabled: false } });
  assert.deepEqual(compactionPolicyConfig({ thresholdPercent: 80 }), {
    compaction: { midTurnEnabled: false, thresholdPercent: 80 },
  });
  assert.deepEqual(
    compactionPolicyConfig({
      thresholdTokens: 256_000,
      thresholdPercent: 80,
      keepRecentTokens: 32_000,
      reserveTokens: 16_384,
    }),
    {
      compaction: {
        midTurnEnabled: false,
        thresholdTokens: 256_000,
        keepRecentTokens: 32_000,
        reserveTokens: 16_384,
      },
    },
  );
  assert.deepEqual(compactionPolicyConfig({ thresholdPercent: 100 }), {
    compaction: { midTurnEnabled: false },
  });
});

test('policy state reads every compaction knob from configuration', () => {
  const values = new Map<string, unknown>([
    [COMPACTION_THRESHOLD_KEY, -1],
    [COMPACTION_PERCENT_KEY, 80],
    [COMPACTION_KEEP_RECENT_KEY, 32_000],
    [COMPACTION_RESERVE_KEY, 16_384],
  ]);
  const state = new CompactionPolicyState();
  state.read({ get: <T>(key: string, fallback: T) => (values.get(key) ?? fallback) as T });
  assert.deepEqual(state.value, {
    thresholdTokens: undefined,
    thresholdPercent: 80,
    keepRecentTokens: 32_000,
    reserveTokens: 16_384,
  });
  state.clear();
  assert.deepEqual(state.value, {});
});
