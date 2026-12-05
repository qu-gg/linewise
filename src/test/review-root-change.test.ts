import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fixture } from './review-fixture.js';

test('removing a workspace root makes its pending review outside and unappliable', async (context) => {
  const current = await fixture();
  const removed = await mkdtemp(path.join(tmpdir(), 'vs-omp-review-removed-'));
  context.after(async () => {
    await current.cleanup();
    await rm(removed, { recursive: true, force: true });
  });
  current.guard.setWorkspaceRoots([current.root, removed]);
  const target = path.join(removed, 'pending.txt');
  current.data.set(target, 'baseline');
  await current.journal.write('session', target, 'agent');
  const change = current.journal.list()[0]!;
  assert.equal(change.state, 'pending');
  current.guard.setWorkspaceRoots([current.root]);
  await current.journal.invalidateRemovedRoots([removed]);
  assert.equal((await current.guard.resolve(target)).inside, false);
  assert.equal(current.journal.list()[0]!.state, 'conflict');
  assert.equal(current.data.get(target), 'agent');
});
