import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_NATIVE_SESSION_MIB,
  MAX_NATIVE_SESSION_MIB,
  MIN_NATIVE_SESSION_MIB,
  nativeSessionBudgetBytes,
  nativeSessionBudgetErrorText,
  nativeSessionBudgetMiB,
  nativeSessionBudgetTitle,
  nativeSessionMiB,
} from '../native-session-budget.js';

test('native session budget defaults to 128 MiB and clamps whole MiB values', () => {
  assert.equal(DEFAULT_NATIVE_SESSION_MIB, 128);
  assert.equal(nativeSessionMiB(undefined), 128);
  assert.equal(nativeSessionMiB('128'), 128);
  assert.equal(nativeSessionMiB(Number.NaN), 128);
  assert.equal(nativeSessionMiB(128.6), 129);
  assert.equal(nativeSessionMiB(1), MIN_NATIVE_SESSION_MIB);
  assert.equal(nativeSessionMiB(10_000), MAX_NATIVE_SESSION_MIB);
  assert.equal(nativeSessionBudgetBytes(64), 64 * 1024 * 1024);
  assert.equal(nativeSessionBudgetMiB(32 * 1024 * 1024), 32);
  assert.match(nativeSessionBudgetTitle(32 * 1024 * 1024), /32 MB storage budget/);
  assert.match(nativeSessionBudgetErrorText(64 * 1024 * 1024), /64 MB storage budget/);
});
