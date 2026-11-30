import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanupFailureMessage, finishToolScope } from '../cleanup-recovery.js';
import type { ToolCleanupTarget } from '../cleanup-recovery.js';

function target(
  finish: () => Promise<void>,
  cleanupFailed = false,
  cleanupCause?: unknown,
): ToolCleanupTarget {
  return { cleanupFailed, cleanupCause, finish };
}

test('clean and failed tool scopes are reported without reusing a bad scope', async () => {
  assert.deepEqual(await finishToolScope(undefined), { status: 'clean' });
  assert.deepEqual(await finishToolScope(target(async () => {})), { status: 'clean' });

  const failed = target(async () => {}, true, new Error('stale process group'));
  const result = await finishToolScope(failed);
  assert.equal(result.status, 'failed');
  if (result.status === 'failed') {
    assert.match(result.message, /stale process group/);
    assert.match(result.message, /Reconnect/);
    assert.equal(result.cause, undefined);
  }
});

test('finish failures retain their cause and use the actionable message', async () => {
  const cause = new Error('EPERM');
  const error = new Error('manager dispose failed', { cause });
  const failed = target(async () => {
    throw error;
  });
  const result = await finishToolScope(failed);
  assert.equal(result.status, 'failed');
  if (result.status === 'failed') {
    assert.match(result.message, /EPERM/);
    assert.match(result.message, /Reconnect to replace/);
    assert.equal(result.cause, error);
  }

  const fallback = cleanupFailureMessage(target(async () => {}, true));
  assert.match(fallback, /terminal process-group cleanup failed/);

  const stringFailure = await finishToolScope(
    target(async () => {
      throw 'plain failure';
    }),
  );
  assert.equal(stringFailure.status, 'failed');
  if (stringFailure.status === 'failed') assert.match(stringFailure.message, /plain failure/);
});
