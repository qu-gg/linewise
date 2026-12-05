import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CHILD_EVENT_FILE_BYTES, appendChildEvent, boundedChildEvents } from '../child-events.js';

test('child event files remain under the documented byte budget', async (context) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'vs-omp-child-events-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const line = JSON.stringify({ text: 'x'.repeat(4000) });
  for (let index = 0; index < 200; index++) await appendChildEvent(directory, line);
  const file = path.join(directory, 'children.jsonl');
  assert.ok((await stat(file)).size <= CHILD_EVENT_FILE_BYTES);
  const lines = (await readFile(file, 'utf8')).trim().split('\n');
  assert.equal(lines.at(-1), line);
  assert.ok(lines.length < 200);
});

test('bounded child event text keeps complete trailing lines within the byte limit', () => {
  const text = ['a'.repeat(30), 'b'.repeat(30), 'c'.repeat(30)].join('\n');
  const bounded = boundedChildEvents(text, 70);
  assert.equal(bounded, `${'b'.repeat(30)}\n${'c'.repeat(30)}\n`);
  assert.ok(Buffer.byteLength(bounded) <= 70);
});
