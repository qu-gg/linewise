import assert from 'node:assert/strict';
import test from 'node:test';
import { childSummary } from '../child-summary.js';

const reported = [
  {
    id: 'Alpha',
    agent: 'task',
    exitCode: 0,
    tokens: 10,
    contextTokens: 2,
    contextWindow: 100,
    usage: { input: 8, output: 2 },
  },
  { id: 'Beta', agent: 'task', exitCode: 1, aborted: false, extra: 'ignored' },
];

test('summary renders only reported child usage fields', () => {
  const summary = childSummary({
    usage: { input: 99, output: 99 },
    results: reported,
  });
  assert.ok(summary);
  assert.match(
    summary,
    /- Alpha \(task\): completed, 10 tokens, context 2\/100, input 8, output 2/,
  );
  assert.match(summary, /- Beta \(task\): failed/);
  assert.doesNotMatch(summary, /99/);
  assert.doesNotMatch(summary, /ignored/);
  assert.doesNotMatch(summary, /(^|, )0 tokens/);
});

test('summary marks aborted children stopped and hides missing fields', () => {
  const summary = childSummary({ results: [{ id: 'Gamma', aborted: true }] });
  assert.equal(
    summary,
    '\n\nDelegated child usage (runtime-reported; parent footer is aggregate-only):\n- Gamma: stopped',
  );
});

test('summary is absent without reported child results', () => {
  assert.equal(childSummary(undefined), undefined);
  assert.equal(childSummary({ usage: {} }), undefined);
  assert.equal(childSummary({ results: [] }), undefined);
  assert.equal(childSummary({ results: [{}] }), undefined);
});

test('summary is bounded to eight children', () => {
  const results = Array.from({ length: 9 }, (_, index) => ({
    id: `Child${index}`,
    exitCode: 0,
  }));
  const summary = childSummary({ results });
  assert.ok(summary);
  assert.equal(summary.split('\n').filter((line) => line.startsWith('- ')).length, 8);
});
