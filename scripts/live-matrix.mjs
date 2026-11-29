#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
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
const cases = selectedCases(process.argv.slice(2));
const startedAt = new Date().toISOString();
const results = [];
let failed = false;

for (const scenario of cases) {
  console.log(`\n=== live matrix: ${limits.model} / ${scenario} ===`);
  const result = spawnSync(process.execPath, ['scripts/test-extension.mjs'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      VS_OMP_LIVE_TESTS: '1',
      VS_OMP_LIVE_MODEL: limits.model,
      VS_OMP_LIVE_CASE: scenario,
      VS_OMP_LIVE_SECONDS: String(limits.seconds),
      VS_OMP_LIVE_REQUESTS: String(limits.requests),
      VS_OMP_LIVE_TOOLS: String(limits.tools),
      VS_OMP_LIVE_TOKENS: String(limits.tokens),
      VS_OMP_LIVE_RUN_SECONDS: String(limits.runSeconds),
      ...(limits.transport ? { VS_OMP_LIVE_TRANSPORT: '1' } : {}),
    },
    stdio: 'inherit',
  });
  const passed = result.status === 0;
  failed ||= !passed;
  results.push({
    scenario,
    passed,
    status: result.status,
    signal: result.signal,
    requests: limits.requests,
    tools: limits.tools,
    tokens: limits.tokens,
  });
  if (!passed) console.error(`FAIL: ${limits.model} / ${scenario}`);
}

const report = {
  schema: 1,
  model: limits.model,
  startedAt,
  finishedAt: new Date().toISOString(),
  limits,
  results,
};
await mkdir(path.join('reports', 'live'), { recursive: true, mode: 0o700 });
const file = path.join(
  'reports',
  'live',
  `matrix-${startedAt.replaceAll(':', '-').replaceAll('.', '-')}.json`,
);
await writeFile(file, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
console.log(`\nLive matrix report: ${file}`);
if (failed) process.exitCode = 1;
