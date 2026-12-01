import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function text(value, fallback = 'unknown') {
  return typeof value === 'string' && value ? value.replaceAll('|', '\\|') : fallback;
}

function number(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function countValue(value, fallback) {
  const parsed = number(value);
  return parsed === undefined ? fallback : parsed;
}

function stringList(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
}

function publicTokens(tokens) {
  if (!tokens || typeof tokens !== 'object') return {};
  return {
    input: number(tokens.input) ?? 0,
    output: number(tokens.output) ?? 0,
    cacheRead: number(tokens.cacheRead) ?? 0,
    cacheWrite: number(tokens.cacheWrite) ?? 0,
    totalTokens: number(tokens.totalTokens) ?? 0,
  };
}

function publicCost(cost) {
  if (!cost || typeof cost !== 'object') return { usd: null, source: 'absent', tokens: {} };
  return {
    usd: number(cost.usd) ?? null,
    source: text(cost.source, 'absent'),
    tokens: publicTokens(cost.tokens),
    complete: cost.complete === true,
  };
}

function publicUx(ux) {
  if (!ux) return undefined;
  return {
    passed: ux.passed === true,
    screenshots: stringList(ux.screenshots),
    checks: stringList(ux.checks),
  };
}

function publicResult(result) {
  const source = result || {};
  return {
    scenario: text(source.scenario),
    tier: number(source.tier),
    passed: source.passed === true,
    classification: text(source.classification, 'product-regression'),
    requests: countValue(source.requests, 0),
    tools: countValue(source.tools, 0),
    latencyMs: countValue(source.latencyMs, 0),
    cost: publicCost(source.cost),
    ux: publicUx(source.ux),
  };
}

function publicModelInfo(info) {
  if (!info) return undefined;
  return {
    id: text(info.id),
    name: text(info.name),
    free: info.free === true,
    tools: info.tools === true,
    images: info.images === true,
    contextLength: number(info.contextLength),
  };
}

function publicLimits(limits) {
  if (!limits || typeof limits !== 'object') return {};
  return {
    requests: number(limits.requests),
    tools: number(limits.tools),
    tokens: number(limits.tokens),
    seconds: number(limits.seconds),
    runSeconds: number(limits.runSeconds),
    usdLimit: number(limits.usdLimit),
  };
}

function publicTotals(totals) {
  if (!totals || typeof totals !== 'object') return {};
  return {
    requests: number(totals.requests) ?? 0,
    tools: number(totals.tools) ?? 0,
    latencyMs: number(totals.latencyMs) ?? 0,
    cost: publicCost(totals.cost),
  };
}

function publicSummary(summary) {
  if (!summary || typeof summary !== 'object') return {};
  return Object.fromEntries(
    Object.entries(summary).filter(([, value]) => typeof value === 'number'),
  );
}

export function publicModelReport(report) {
  const source = report || {};
  return {
    schema: countValue(source.schema, 2),
    model: text(source.model),
    modelInfo: publicModelInfo(source.modelInfo),
    startedAt: text(source.startedAt),
    finishedAt: text(source.finishedAt),
    limits: publicLimits(source.limits),
    totals: publicTotals(source.totals),
    summary: publicSummary(source.summary),
    results: Array.isArray(source.results) ? source.results.map(publicResult) : [],
  };
}

function costText(cost) {
  if (cost?.usd === null || cost?.usd === undefined) return 'unknown';
  return `$${cost.usd.toFixed(6)}`;
}

function uxText(ux) {
  if (!ux) return 'n/a';
  if (!ux.passed) return 'no';
  return `yes (${ux.screenshots.join(', ')})`;
}

function resultRow(result) {
  const outcome = result.passed ? 'pass' : result.classification;
  return `| ${text(result.scenario)} | ${result.tier ?? '?'} | ${outcome} | ${result.requests} | ${result.tools} | ${Math.round(result.latencyMs / 1000)}s | ${costText(result.cost)} | ${uxText(result.ux)} |`;
}

function summaryText(summary) {
  const entries = Object.entries(summary).map(([key, value]) => `${key}=${value}`);
  return entries.length ? entries.join(', ') : 'none';
}

function modelSection(report) {
  const model = publicModelReport(report);
  const info = model.modelInfo;
  const rows = model.results.map(resultRow);
  const catalog = `free=${info?.free ?? 'unknown'}; tools=${info?.tools ?? 'unknown'}; images=${info?.images ?? 'unknown'}`;
  return [
    `## ${model.model}`,
    '',
    `- Catalog: ${info?.name ?? 'unknown'}; ${catalog}`,
    `- Totals: ${model.totals.requests} requests, ${model.totals.tools} tools, ${Math.round(model.totals.latencyMs / 1000)}s, ${costText(model.totals.cost)}`,
    `- Summary: ${summaryText(model.summary)}`,
    '',
    '| Scenario | Tier | Result | Requests | Tools | Time | Cost | UX |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...rows,
    '',
  ];
}

export function renderReport(report) {
  const models = Array.isArray(report?.models)
    ? report.models.map(publicModelReport)
    : [publicModelReport(report)];
  return [
    '# Linewise live model matrix',
    '',
    `Generated: ${text(models[0]?.finishedAt, 'unknown')}`,
    `Models: ${models.map((model) => model.model).join(', ')}`,
    '',
    'Reports are private, bounded, and contain no prompts, transcripts, credentials, or provider payloads.',
    '',
    ...models.flatMap(modelSection),
  ].join('\n');
}

async function main() {
  const target = process.argv[2];
  if (!target) throw new Error('Usage: live:report -- <reports/live/run-directory>');
  const file = target.endsWith('.json') ? target : path.join(target, 'summary.json');
  const report = JSON.parse(await readFile(file, 'utf8'));
  const markdown = renderReport(report);
  const output = file.replace(/\.json$/, '.md');
  await writeFile(output, `${markdown}\n`, { mode: 0o600 });
  console.log(`Live report summary: ${output}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  await main();
