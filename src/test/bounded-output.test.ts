import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { BoundedOutput } from '../bounded-output.js';

function reference(chunks: string[], limit: number): { output: string; truncated: boolean } {
  let output = '';
  let truncated = false;
  for (const text of chunks) {
    const bytes = Buffer.from(output + text);
    let start = Math.max(0, bytes.length - limit);
    truncated ||= start > 0;
    while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start++;
    output = bytes.toString('utf8', start);
  }
  return { output, truncated };
}

test('bounded output matches the reference UTF-8 truncation across byte limits', () => {
  const chunks = ['a', 'é', '😀', 'bc', '🙂x', 'z'.repeat(300), '\n', '日本語'];
  for (let limit = 0; limit <= 32; limit++) {
    const buffer = new BoundedOutput(limit);
    for (const chunk of chunks) buffer.append(chunk);
    const expected = reference(chunks, limit);
    assert.equal(buffer.snapshot(), expected.output, `limit ${limit}`);
    assert.equal(buffer.wasTruncated, expected.truncated, `limit ${limit}`);
  }
});

test('bounded output handles a chunk larger than the limit', () => {
  const buffer = new BoundedOutput(8);
  buffer.append('prefix');
  buffer.append('🔥🔥🔥');
  const expected = reference(['prefix', '🔥🔥🔥'], 8);
  assert.equal(buffer.snapshot(), expected.output);
  assert.equal(buffer.wasTruncated, true);
});
test('bounded output retains many small chunks without growing unbounded', () => {
  const buffer = new BoundedOutput(64 * 1024);
  const started = performance.now();
  for (let index = 0; index < 10_000; index++) buffer.append(index % 7 === 0 ? 'é' : 'x');
  const elapsed = performance.now() - started;
  assert.equal(typeof buffer.snapshot(), 'string');
  assert.ok(elapsed < 5000, `append burst took ${elapsed.toFixed(0)} ms`);
  assert.equal(buffer.wasTruncated, false);
});

test('bounded output clears retained text but keeps the truncation marker', () => {
  const buffer = new BoundedOutput(2);
  buffer.append('abcd');
  buffer.clear();
  assert.equal(buffer.snapshot(), '');
  assert.equal(buffer.wasTruncated, true);
});
