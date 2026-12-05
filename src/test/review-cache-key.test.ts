import assert from 'node:assert/strict';
import test from 'node:test';
import { changeCacheKey } from '../review-types.js';
import type { Change } from '../review-types.js';

function change(overrides: Partial<Change> = {}): Change {
  return {
    id: 'change',
    sessionId: 'session',
    path: '/file.txt',
    before: 'before',
    after: 'after',
    state: 'pending',
    updatedAt: 1,
    ...overrides,
  };
}

test('revision-keyed review caches do not hash file text', () => {
  const first = change({ revision: 7 });
  const second = change({ revision: 7, before: 'x'.repeat(200_000), after: 'y'.repeat(200_000) });
  assert.equal(changeCacheKey(first), 'change:r7:pending');
  assert.equal(changeCacheKey(second), 'change:r7:pending');
});

test('legacy changes still key on bounded full-text digests', () => {
  const first = change();
  const changed = change({ before: 'different' });
  assert.notEqual(changeCacheKey(first), changeCacheKey(changed));
  assert.match(changeCacheKey(first), /^change:u1:pending:[a-f0-9]{16}:[a-f0-9]{16}:[a-f0-9]{16}$/);
});
