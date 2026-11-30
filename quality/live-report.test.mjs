import assert from 'node:assert/strict';
import test from 'node:test';
import { publicModelReport, renderReport } from '../scripts/live-report.mjs';

const report = {
  schema: 2,
  model: 'openrouter/example:free',
  apiKey: 'SECRET_API_KEY',
  modelInfo: {
    id: 'example',
    name: 'Example',
    free: true,
    tools: true,
    images: false,
    contextLength: 1000,
    private: 'SECRET_MODEL',
  },
  startedAt: '2026-01-01T00:00:00.000Z',
  finishedAt: '2026-01-01T00:01:00.000Z',
  limits: { requests: 1, usdLimit: 0.1 },
  totals: {
    requests: 1,
    tools: 2,
    latencyMs: 1000,
    cost: { usd: 0, source: 'provider', tokens: { totalTokens: 10 } },
  },
  summary: { passed: 1 },
  results: [
    {
      scenario: 'readout',
      tier: 0,
      passed: true,
      classification: 'pass',
      requests: 1,
      tools: 2,
      latencyMs: 1000,
      cost: { usd: 0, source: 'provider', tokens: { totalTokens: 10 } },
      prompt: 'SECRET_PROMPT',
      transcript: 'SECRET_TRANSCRIPT',
      ux: { passed: true, screenshots: ['readout.png'], checks: ['transcript hierarchy'] },
    },
  ],
  models: undefined,
};

test('public model reports use an allowlist and omit prompts, secrets, and payloads', () => {
  const publicReport = publicModelReport(report);
  const text = JSON.stringify(publicReport);
  assert.doesNotMatch(text, /SECRET_|apiKey|SECRET_PROMPT|SECRET_TRANSCRIPT/);
  assert.equal(publicReport.modelInfo.free, true);
  assert.equal(publicReport.modelInfo.private, undefined);
  assert.equal(publicReport.results[0].ux.screenshots[0], 'readout.png');
  assert.equal(publicReport.results[0].prompt, undefined);
});

test('matrix Markdown is deterministic and sanitized', () => {
  const markdown = renderReport(report);
  assert.match(markdown, /# Linewise live model matrix/);
  assert.match(markdown, /readout/);
  assert.match(markdown, /pass/);
  assert.match(markdown, /readout\.png/);
  assert.doesNotMatch(markdown, /SECRET_|SECRET_PROMPT|SECRET_TRANSCRIPT/);
  assert.equal(
    renderReport({ models: [report, report] }).match(/## openrouter\/example:free/g).length,
    2,
  );
});
