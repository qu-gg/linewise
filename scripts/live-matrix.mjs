import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { overBudget, remainingUsd, usageCost } from './live-budget.mjs';
import { liveSettings } from './live-guard.mjs';
import { inspectOpenRouterModel, loadOpenRouterCatalog, openRouterModel } from './live-models.mjs';
import { renderReport } from './live-report.mjs';
import { scenario, selectScenarios, unsupportedCapability } from './live-scenarios.mjs';

const ALLOWED_FLAGS = new Set(['--all', '--smoke']);
const OPTIONS = new Set(['--cases', '--tier', '--model', '--models']);

function option(args, name) {
  const prefix = `${name}=`;
  const inline = args.find((argument) => argument.startsWith(prefix));
  if (inline) return inline.slice(prefix.length);
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function models(args, environment) {
  const explicit = option(args, '--models') ?? option(args, '--model');
  const raw = explicit ?? environment.VS_OMP_LIVE_MODEL;
  if (!raw) throw new Error('An exact live model selector is required.');
  const values = raw
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  if (!values.length || new Set(values).size !== values.length)
    throw new Error('Live models must be a non-empty unique list.');
  return values;
}

export function parseArgs(args = process.argv.slice(2), environment = process.env) {
  for (const argument of args) {
    if (!argument.startsWith('--')) continue;
    const name = argument.split('=')[0];
    if (!ALLOWED_FLAGS.has(name) && !OPTIONS.has(name))
      throw new Error(`Unknown live matrix option: ${name}`);
  }
  return { args, selection: selectScenarios(args, environment), models: models(args, environment) };
}

function safeName(model) {
  return model.replace(/[^A-Za-z0-9._-]+/g, '-');
}

function classificationSummary(results) {
  const summary = {
    passed: 0,
    budget: 0,
    productRegression: 0,
    providerTransient: 0,
    modelCapability: 0,
    infrastructure: 0,
    uxReview: 0,
  };
  for (const result of results) {
    if (result.passed) summary.passed++;
    else if (result.classification === 'budget') summary.budget++;
    else if (result.classification === 'product-regression') summary.productRegression++;
    else if (result.classification === 'provider-transient') summary.providerTransient++;
    else if (result.classification === 'model-capability') summary.modelCapability++;
    else if (result.classification === 'infrastructure') summary.infrastructure++;
    else if (result.classification === 'ux-review') summary.uxReview++;
    else summary.productRegression++;
  }
  return summary;
}

function addTotals(totals, result) {
  totals.requests += result.requests;
  totals.tools += result.tools;
  totals.latencyMs += result.latencyMs;
  for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'totalTokens'])
    totals.cost.tokens[key] += result.cost.tokens[key] ?? 0;
  if (result.cost.usd === null) totals.cost.complete = false;
  else totals.cost.usd = (totals.cost.usd ?? 0) + result.cost.usd;
  if (result.cost.source === 'provider' && result.cost.complete) totals.cost.provider = true;
}

function resultFor(scenarioId, extra) {
  return {
    scenario: scenarioId,
    tier: scenario(scenarioId).tier,
    passed: false,
    classification: 'product-regression',
    requests: 0,
    tools: 0,
    latencyMs: 0,
    cost: { usd: null, source: 'absent', tokens: {}, complete: false },
    ...extra,
  };
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return undefined;
  }
}

function caseEnvironment(model, scenarioId, limits, outputDir, caseLimit) {
  return {
    ...process.env,
    VS_OMP_LIVE_TESTS: '1',
    VS_OMP_LIVE_MODEL: model,
    VS_OMP_LIVE_CASE: scenarioId,
    VS_OMP_LIVE_RESULT_FILE: path.join(outputDir, '.case-result.json'),
    VS_OMP_LIVE_SECONDS: String(limits.seconds),
    VS_OMP_LIVE_REQUESTS: String(
      scenarioId === 'web-tasks' ? Math.max(32, limits.requests) : limits.requests,
    ),
    VS_OMP_LIVE_TOOLS: String(limits.tools),
    VS_OMP_LIVE_TOKENS: String(limits.tokens),
    VS_OMP_LIVE_RUN_SECONDS: String(limits.runSeconds),
    ...(caseLimit === undefined ? {} : { VS_OMP_LIVE_USD_LIMIT: String(caseLimit) }),
    ...(scenario(scenarioId).requires?.tools ? { VS_OMP_LIVE_REQUIRED_TOOLS: '1' } : {}),
    ...(limits.transport || scenarioId === 'mixed-history' ? { VS_OMP_LIVE_TRANSPORT: '1' } : {}),
    VS_OMP_LIVE_UX_READY: path.join(outputDir, 'ux-ready.json'),
    VS_OMP_LIVE_UX_DONE: path.join(outputDir, 'ux-done.json'),
    VS_OMP_LIVE_UX_OUTPUT: path.join(outputDir, 'ux'),
  };
}

function publicUx(ux) {
  if (!ux) return undefined;
  return {
    passed: ux.passed === true,
    checks: Array.isArray(ux.checks) ? ux.checks : [],
    screenshots: Array.isArray(ux.screenshots) ? ux.screenshots : [],
  };
}

function listCount(value, list) {
  if (typeof value === 'number') return value;
  return Array.isArray(list) ? list.length : 0;
}

function failedClassification(recorded) {
  if (!recorded) return 'infrastructure';
  if (typeof recorded.classification === 'string') return recorded.classification;
  return 'product-regression';
}

function caseUsage(observer) {
  return Array.isArray(observer?.usage) ? observer.usage : [];
}

function caseResult(modelInfo, scenarioId, processResult, recorded, observer, ux, latencyMs) {
  const passed = processResult.status === 0 && recorded?.passed === true;
  return resultFor(scenarioId, {
    passed,
    classification: passed ? 'pass' : failedClassification(recorded),
    requests: listCount(recorded?.requests, observer?.requests),
    tools: listCount(recorded?.tools, observer?.tools),
    latencyMs,
    cost: usageCost(caseUsage(observer), modelInfo),
    status: processResult.status,
    signal: processResult.signal,
    ux: publicUx(ux),
  });
}

async function runCase(model, modelInfo, scenarioId, limits, outputDir) {
  const resultFile = path.join(outputDir, '.case-result.json');
  const started = Date.now();
  const caseLimit = remainingUsd(limits.usdLimit, limits.spentUsd ?? 0);
  const processResult = spawnSync(process.execPath, ['scripts/test-extension.mjs'], {
    cwd: process.cwd(),
    env: caseEnvironment(model, scenarioId, limits, outputDir, caseLimit),
    stdio: 'inherit',
  });
  const recorded = await readJson(resultFile);
  await rm(resultFile, { force: true });
  const observer = recorded?.reportFile ? await readJson(recorded.reportFile) : undefined;
  const ux = await readJson(path.join(outputDir, 'ux', 'result.json'));
  return caseResult(
    modelInfo,
    scenarioId,
    processResult,
    recorded,
    observer,
    ux,
    Date.now() - started,
  );
}

function validateTier(selection, limits, modelInfo, model) {
  if (selection.modelTier === 'free' && !modelInfo)
    throw new Error(`Free tier requires a catalog model: ${model}`);
  if (selection.modelTier === 'free' && !modelInfo.free)
    throw new Error(`Free tier requires a $0 model: ${model}`);
  if (selection.modelTier === 'capability' && limits.usdLimit === undefined)
    throw new Error('Capability tier requires VS_OMP_LIVE_USD_LIMIT.');
}

async function executeScenario(model, modelInfo, scenarioId, limits, selection, runLimit) {
  const unsupported = unsupportedCapability(modelInfo, scenarioId);
  if (unsupported)
    return resultFor(scenarioId, {
      classification: 'model-capability',
      reason: `Model does not advertise ${unsupported}.`,
    });
  if (runLimit && overBudget(runLimit.usdLimit, runLimit.spentUsd))
    return resultFor(scenarioId, {
      classification: 'budget',
      reason: 'Aggregate USD limit reached.',
    });
  const outputDir = path.join(selection.runDir, safeName(model), scenarioId.replaceAll('/', '-'));
  await mkdir(outputDir, { recursive: true, mode: 0o700 });
  const result = await runCase(model, modelInfo, scenarioId, runLimit ?? limits, outputDir);
  if (!result.passed)
    console.error(`${result.classification.toUpperCase()}: ${model} / ${scenarioId}`);
  return result;
}

function buildReport(model, modelInfo, limits, startedAt, runLimit, totals, results) {
  if (totals.cost.provider) totals.cost.source = 'provider';
  if (!totals.cost.complete) totals.cost.source = 'partial';
  return {
    schema: 2,
    model,
    modelInfo,
    startedAt,
    finishedAt: new Date().toISOString(),
    limits: { ...limits, usdLimit: limits.usdLimit, spentUsd: runLimit?.spentUsd },
    totals,
    summary: classificationSummary(results),
    results,
  };
}

async function runModel(model, selection, environment) {
  const settings = { ...environment, VS_OMP_LIVE_TESTS: '1', VS_OMP_LIVE_MODEL: model };
  const limits = liveSettings(settings);
  const modelInfo = selection.modelInfo;
  validateTier(selection, limits, modelInfo, model);
  const startedAt = new Date().toISOString();
  const totals = {
    requests: 0,
    tools: 0,
    latencyMs: 0,
    cost: {
      usd: null,
      complete: true,
      provider: false,
      source: modelInfo ? 'catalog' : 'absent',
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
    },
  };
  const runLimit = limits.usdLimit === undefined ? undefined : { ...limits, spentUsd: 0 };
  const results = [];
  for (const scenarioId of selection.ids) {
    const result = await executeScenario(model, modelInfo, scenarioId, limits, selection, runLimit);
    results.push(result);
    addTotals(totals, result);
    if (runLimit && result.cost.usd !== null) runLimit.spentUsd += result.cost.usd;
  }
  return buildReport(model, modelInfo, limits, startedAt, runLimit, totals, results);
}

async function writeModelReport(report, runDir) {
  const base = path.join(runDir, safeName(report.model));
  await writeFile(`${base}.json`, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  await writeFile(`${base}.md`, `${renderReport(report)}\n`, { mode: 0o600 });
}

export async function runMatrix(args = process.argv.slice(2), environment = process.env) {
  const parsed = parseArgs(args, environment);
  const startedAt = new Date().toISOString();
  const runDir = path.join(
    'reports',
    'live',
    `matrix-${startedAt.replaceAll(':', '-').replaceAll('.', '-')}`,
  );
  await mkdir(runDir, { recursive: true, mode: 0o700 });
  const catalog = parsed.models.some((model) => openRouterModel(model))
    ? await loadOpenRouterCatalog()
    : undefined;
  const reports = [];
  for (const model of parsed.models) {
    const modelInfo =
      catalog && openRouterModel(model) ? inspectOpenRouterModel(catalog, model) : undefined;
    const report = await runModel(model, { ...parsed.selection, modelInfo, runDir }, environment);
    reports.push(report);
    await writeModelReport(report, runDir);
  }
  const summary = { schema: 2, startedAt, finishedAt: new Date().toISOString(), models: reports };
  await writeFile(path.join(runDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`, {
    mode: 0o600,
  });
  await writeFile(path.join(runDir, 'summary.md'), `${renderReport(summary)}\n`, { mode: 0o600 });
  const passes = reports.reduce((total, report) => total + report.summary.passed, 0);
  const failures = reports.reduce(
    (total, report) => total + report.results.filter((result) => !result.passed).length,
    0,
  );
  console.log(`\nLive matrix summary: ${passes} passed, ${failures} failed.`);
  console.log(`Live matrix report: ${runDir}`);
  if (failures) process.exitCode = 1;
  return { runDir, reports };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  await runMatrix();
