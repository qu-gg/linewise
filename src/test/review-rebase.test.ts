import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fixture } from './review-fixture.js';

test('reusing a conflicted review clears the conflict when disk matches its postimage', async (context) => {
  const current = await fixture();
  context.after(current.cleanup);
  const target = path.join(current.root, 'reused.txt');
  current.data.set(target, 'baseline');
  await current.journal.write('session', target, 'agent');
  const change = current.journal.list()[0]!;
  current.data.set(target, 'external');
  await assert.rejects(current.journal.discard(change.id), /newer user/);
  assert.equal(current.journal.list()[0]!.state, 'conflict');
  current.data.set(target, 'agent');
  await current.journal.write('session', target, 'next', undefined, 'agent');
  const reused = current.journal.list()[0]!;
  assert.equal(reused.before, 'baseline');
  assert.equal(reused.after, 'next');
  assert.equal(reused.state, 'pending');
});
