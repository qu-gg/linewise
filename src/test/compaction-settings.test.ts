import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  COMPACTION_THRESHOLD_KEY,
  COMPACTION_THRESHOLD_SETTING,
  CompactionThresholdState,
  DEFAULT_COMPACTION_THRESHOLD_TOKENS,
  MAX_COMPACTION_THRESHOLD_TOKENS,
  MIN_COMPACTION_THRESHOLD_TOKENS,
  compactionThresholdConfig,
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
});
