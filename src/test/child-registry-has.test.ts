import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ChildRegistry } from '../child-registry.js';

test('repeated child registry lookups do not reparse or duplicate events', async (context) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'vs-omp-child-registry-'));
  const registry = new ChildRegistry(directory, () => {});
  context.after(async () => {
    registry.stop();
    await rm(directory, { recursive: true, force: true });
  });
  await registry.start();
  const line = JSON.stringify({
    version: 1,
    at: Date.now(),
    kind: 'start',
    childId: 'child-1',
    status: 'running',
  });
  await writeFile(path.join(directory, 'children.jsonl'), `${line}\n`, { mode: 0o600 });
  for (let attempt = 0; attempt < 50 && registry.snapshot().length === 0; attempt++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  const before = JSON.stringify(registry.snapshot());
  assert.equal(before.includes('child-1'), true);
  for (let index = 0; index < 20; index++) assert.equal(registry.has('child-1'), true);
  assert.equal(JSON.stringify(registry.snapshot()), before);
});
