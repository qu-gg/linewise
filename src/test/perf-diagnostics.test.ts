import test from 'node:test';
import assert from 'node:assert/strict';
import { PerformanceDiagnostics } from '../perf-diagnostics.js';

test('performance diagnostics stay off until explicitly enabled and remain bounded', (context) => {
  let enabled = false;
  const lines: string[] = [];
  const diagnostics = new PerformanceDiagnostics(
    () => enabled,
    (line) => lines.push(line),
    2,
  );
  context.after(() => diagnostics.dispose());
  diagnostics.update(1, 2);
  diagnostics.review(3);
  diagnostics.save(4);
  diagnostics.record(5, 6);
  diagnostics.frame(7);
  assert.deepEqual(diagnostics.snapshot().samples, []);
  assert.equal(lines.length, 0);
  enabled = true;
  diagnostics.update(1, 2);
  diagnostics.review(3);
  diagnostics.save(4);
  diagnostics.record(5, 100);
  diagnostics.frame(7);
  assert.equal(diagnostics.snapshot().samples.at(-1)!.frameMs, 7);
  diagnostics.record(8, 200);
  diagnostics.record(9, 300);
  const { samples, summary } = diagnostics.snapshot();
  assert.equal(samples.length, 2);
  assert.equal(summary.samples, 2);
  assert.equal(samples[0]!.postBytes, 200);
  assert.equal(samples[1]!.postBytes, 300);
  assert.equal(summary.postBytes.max, 300);
  assert.ok(Number.isFinite(summary.eventLoopLagMs.p95));
  assert.equal(lines.length, 3);
  assert.ok(lines.every((line) => JSON.parse(line).kind === 'perf'));
  enabled = false;
  diagnostics.record(10, 400);
  assert.equal(diagnostics.snapshot().samples.length, 2);
  enabled = true;
  diagnostics.frame(11);
  assert.equal(diagnostics.snapshot().samples.at(-1)!.frameMs, 11);
});
