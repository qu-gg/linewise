import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatUsd,
  overBudget,
  parseUsdLimit,
  remainingUsd,
  usageCost,
  usageTotals,
} from '../scripts/live-budget.mjs';

const usage = [
  {
    usage: {
      input: 10,
      output: 20,
      cacheRead: 30,
      cacheWrite: 40,
      totalTokens: 100,
      cost: { total: 0.000123 },
    },
  },
  {
    usage: {
      input: 1,
      output: 2,
      cacheRead: 3,
      cacheWrite: 4,
      totalTokens: 10,
      cost: { total: 0.000001 },
    },
  },
];

test('USD limits are explicit and bounded', () => {
  assert.equal(parseUsdLimit({}), undefined);
  assert.equal(parseUsdLimit({ VS_OMP_LIVE_USD_LIMIT: '1.5' }), 1.5);
  for (const value of ['0', '-1', 'Infinity', '1.5.0', '1001'])
    assert.throws(() => parseUsdLimit({ VS_OMP_LIVE_USD_LIMIT: value }), /Invalid/);
});

test('usage totals and provider costs are retained without inventing values', () => {
  assert.deepEqual(usageTotals(usage), {
    input: 11,
    output: 22,
    cacheRead: 33,
    cacheWrite: 44,
    totalTokens: 110,
    complete: true,
  });
  const reported = usageCost(usage, { promptPrice: 1, completionPrice: 2 });
  assert.equal(reported.source, 'provider');
  assert.equal(reported.usd, 0.000124);
  assert.equal(reported.tokens.totalTokens, 110);
  const estimated = usageCost([{ usage: { input: 2, output: 3, totalTokens: 5 } }], {
    promptPrice: 0.5,
    completionPrice: 1,
  });
  assert.equal(estimated.source, 'catalog');
  assert.equal(estimated.usd, 4);
  assert.equal(estimated.complete, false);
  assert.deepEqual(usageCost([]), {
    usd: 0,
    source: 'provider',
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
    complete: false,
  });
  assert.equal(usageCost([{}]).usd, null);
});

test('remaining and aggregate budget checks stop at the cap', () => {
  assert.equal(remainingUsd(1, 0.25), 0.75);
  assert.equal(remainingUsd(undefined, 1), undefined);
  assert.equal(remainingUsd(1, 2), 0);
  assert.equal(overBudget(1, 0.99), false);
  assert.equal(overBudget(1, 1), true);
  assert.equal(overBudget(undefined, 100), false);
  assert.equal(formatUsd(0.000123), '$0.000123');
  assert.equal(formatUsd(null), 'unknown');
});
