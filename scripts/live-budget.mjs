import assert from 'node:assert/strict';

const MAX_USD_LIMIT = 1000;

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function parseUsdLimit(environment = process.env) {
  const raw = environment.VS_OMP_LIVE_USD_LIMIT;
  if (raw === undefined) return undefined;
  const value = Number(raw);
  assert.ok(
    Number.isFinite(value) && value > 0 && value <= MAX_USD_LIMIT,
    'Invalid VS_OMP_LIVE_USD_LIMIT.',
  );
  return value;
}

export function usageTotals(usage = []) {
  const totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 };
  let complete = usage.length > 0;
  for (const entry of usage) {
    const value = entry?.usage ?? {};
    for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'totalTokens']) {
      const count = finiteNumber(value[key]);
      if (count === undefined) complete = false;
      else totals[key] += count;
    }
  }
  return { ...totals, complete };
}

function reportedCost(usage) {
  if (usage.length === 0) return 0;
  let total = 0;
  for (const entry of usage) {
    const cost = finiteNumber(entry?.usage?.cost?.total);
    if (cost === undefined) return undefined;
    total += cost;
  }
  return total;
}

function catalogCost(tokens, pricing) {
  if (!pricing) return undefined;
  const prompt = finiteNumber(pricing.promptPrice);
  const completion = finiteNumber(pricing.completionPrice);
  if (prompt === undefined || completion === undefined) return undefined;
  return (
    (tokens.input + tokens.cacheRead + tokens.cacheWrite) * prompt + tokens.output * completion
  );
}

export function usageCost(usage = [], pricing) {
  const totals = usageTotals(usage);
  const { complete, ...tokens } = totals;
  const reported = reportedCost(usage);
  if (reported !== undefined) return { usd: reported, source: 'provider', tokens, complete };
  const estimated = catalogCost(tokens, pricing);
  if (estimated !== undefined)
    return { usd: estimated, source: 'catalog', tokens, complete: false };
  return { usd: null, source: 'absent', tokens, complete: false };
}

export function remainingUsd(limit, spent) {
  if (limit === undefined) return undefined;
  return Math.max(0, limit - spent);
}

export function overBudget(limit, spent) {
  return limit !== undefined && spent >= limit;
}

export function formatUsd(value) {
  if (value === null || value === undefined) return 'unknown';
  return `$${value.toFixed(6)}`;
}
