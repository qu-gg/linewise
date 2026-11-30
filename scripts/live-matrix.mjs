#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { liveSettings } from './live-guard.mjs';

const workflowCases = [
  'resources',
  'tasks',
  'task-graphs',
  'web-tasks',
  'terminal-handoff',
  'code-actions',
  'retrieval-refactor',
  'notebook-images',
  'notebook-review',
  'image-context',
  'image-formats',
  'rename',
  'readout',
  'shell',
  'outside',
  'browser',
  'owned-browser',
  'browser-session',
  'workspace-symbols',
  'editor',
  'questions',
  'mixed-questions',
  'mixed-session',
  'mixed-history',
  'delegation',
  'instructions',
];

const coreCases = ['readout', 'outside', 'questions', 'mixed-questions', 'editor', 'image-formats'];

function selectedCases(args) {
  const explicit = args.find((argument) => argument.startsWith('--cases='));
  const raw = explicit ? explicit.slice('--cases='.length) : process.env.VS_OMP_LIVE_CASES;
  if (raw) {
    const cases = raw
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    for (const value of cases)
      if (!workflowCases.includes(value) && value !== 'all')
        throw new Error(`Unknown live matrix case: ${value}`);
    return cases;
  }
  return args.includes('--all') ? ['all', ...workflowCases] : coreCases;
}

const limits = liveSettings();
const fallbackModel = process.env.VS_OMP_LIVE_FALLBACK_MODEL;
const specializedFallbackModels = {
  'notebook-images': 'openrouter/openai/gpt-5',
  rename: 'openrouter/openai/gpt-5',
  'browser-session': 'openrouter/openai/gpt-5',
  'mixed-history': 'openrouter/openai/gpt-5',
};
const fallbackFor = (scenario) =>
  fallbackModel ? (specializedFallbackModels[scenario] ?? fallbackModel) : undefined;
if (fallbackModel)
  liveSettings({ ...process.env, VS_OMP_LIVE_MODEL: fallbackModel, VS_OMP_LIVE_CASE: 'all' });
const cases = selectedCases(process.argv.slice(2));
const startedAt = new Date().toISOString();
const results = [];
let failed = false;
let budgetExhausted = 0;
let workflowFailed = 0;
let providerFailed = 0;
let fallbackUsed = 0;

async function runCase(scenario, model, attempt) {
  const resultFile = path.join(
    'reports',
    'live',
    `.case-${process.pid}-${scenario}-${attempt}.json`,
  );
  const result = spawnSync(process.execPath, ['scripts/test-extension.mjs'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      VS_OMP_LIVE_TESTS: '1',
      VS_OMP_LIVE_MODEL: model,
      VS_OMP_LIVE_CASE: scenario,
      VS_OMP_LIVE_RESULT_FILE: resultFile,
      VS_OMP_LIVE_SECONDS: String(limits.seconds),
      VS_OMP_LIVE_REQUESTS: String(
        scenario === 'web-tasks' ? Math.max(32, limits.requests) : limits.requests,
      ),
      VS_OMP_LIVE_TOOLS: String(limits.tools),
      VS_OMP_LIVE_TOKENS: String(limits.tokens),
      VS_OMP_LIVE_RUN_SECONDS: String(limits.runSeconds),
      ...(limits.transport || scenario === 'mixed-history' ? { VS_OMP_LIVE_TRANSPORT: '1' } : {}),
    },
    stdio: 'inherit',
  });
  const passed = result.status === 0;
  let classification = passed ? 'pass' : 'workflow';
  try {
    const recorded = JSON.parse(await readFile(resultFile, 'utf8'));
    if (recorded.classification) classification = recorded.classification;
  } catch {
    // Classification is optional; fall back to workflow.
  }
  await rm(resultFile, { force: true });
  return {
    model,
    passed,
    classification,
    status: result.status,
    signal: result.signal,
  };
}

for (const scenario of cases) {
  console.log(`\n=== live matrix: ${limits.model} / ${scenario} ===`);
  const attempts = [await runCase(scenario, limits.model, 0)];
  const selectedFallback = fallbackFor(scenario);
  if (!attempts[0].passed && selectedFallback && selectedFallback !== limits.model) {
    console.error(`FALLBACK: ${scenario} -> ${selectedFallback}`);
    fallbackUsed++;
    attempts.push(await runCase(scenario, selectedFallback, 1));
    if (!attempts.at(-1).passed) {
      fallbackUsed++;
      attempts.push(await runCase(scenario, selectedFallback, attempts.length));
    }
  }
  const final = attempts.at(-1);
  const passed = final.passed;
  failed ||= !passed;
  if (final.classification === 'budget') budgetExhausted++;
  else if (final.classification === 'workflow') workflowFailed++;
  else if (final.classification === 'provider') providerFailed++;
  results.push({
    scenario,
    passed,
    classification: final.classification,
    model: final.model,
    fallback: attempts.length > 1,
    attempts,
    status: final.status,
    signal: final.signal,
    requests: limits.requests,
    tools: limits.tools,
    tokens: limits.tokens,
  });
  if (!passed) console.error(`${final.classification.toUpperCase()}: ${final.model} / ${scenario}`);
}

const summary = {
  passed: results.filter((result) => result.passed).length,
  budgetExhausted,
  workflowFailed,
  providerFailed,
  fallbackUsed,
};
const report = {
  schema: 1,
  model: limits.model,
  ...(fallbackModel ? { fallbackModel } : {}),
  startedAt,
  finishedAt: new Date().toISOString(),
  limits,
  summary,
  results,
};
await mkdir(path.join('reports', 'live'), { recursive: true, mode: 0o700 });
const file = path.join(
  'reports',
  'live',
  `matrix-${startedAt.replaceAll(':', '-').replaceAll('.', '-')}.json`,
);
await writeFile(file, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
console.log(
  `\nLive matrix summary: ${summary.passed} passed, ${summary.budgetExhausted} budget-exhausted, ${summary.workflowFailed} workflow-failed, ${summary.providerFailed} provider-failed, ${summary.fallbackUsed} fallback-used.`,
);
console.log(`Live matrix report: ${file}`);
if (failed) process.exitCode = 1;
