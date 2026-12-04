import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hasShebang,
  introducesShebang,
  lineNumbersForRead,
  pathReason,
  readLineRanges,
  readTarget,
} from '../file-policy.js';

test('only a leading interpreter shebang is executable text', () => {
  assert.equal(hasShebang('#!/bin/sh\n'), true);
  assert.equal(hasShebang('const marker = "#!";\n'), false);
  assert.equal(hasShebang('#![allow(dead_code)]\nfn main() {}\n'), false);
});

test('introducing a leading interpreter shebang is executable text', () => {
  assert.equal(introducesShebang(null, '#!/bin/sh\n'), true);
  assert.equal(introducesShebang('plain\n', '#!/bin/sh\n'), true);
  assert.equal(introducesShebang('#!/bin/sh\n', '#!/bin/sh\necho updated\n'), false);
  assert.equal(introducesShebang('#!/bin/sh\n', 'echo updated\n'), false);
  assert.equal(introducesShebang('plain\n', 'plain\n'), false);
});

test('privileged URI schemes are refused with the supported surface', () => {
  for (const target of [
    'agent://scout',
    'history://scout',
    'proc://job',
    'omp://session',
    'xd://bash',
    'file:///etc/passwd',
  ]) {
    assert.throws(() => readTarget(target), /local files and directories only/);
    assert.ok(pathReason(target));
  }
  assert.throws(() => readTarget('agent://scout'), /task tool result/);
  assert.throws(() => readTarget('file:///etc/passwd'), /file:\/\/ scheme/);
});

test('read selectors expand into the requested provenance lines', () => {
  assert.equal(readLineRanges('file.txt'), undefined);
  assert.equal(readLineRanges('file.txt:raw'), undefined);
  assert.deepEqual(readLineRanges('file.txt:2-3'), [[2, 3]]);
  assert.deepEqual(readLineRanges('file.txt:1,4-5'), [
    [1, 1],
    [4, 5],
  ]);
  assert.deepEqual(lineNumbersForRead('file.txt', 5), [1, 2, 3, 4, 5]);
  assert.deepEqual(lineNumbersForRead('file.txt:raw', 3), [1, 2, 3]);
  assert.deepEqual(lineNumbersForRead('file.txt:2-3', 5), [2, 3]);
  assert.deepEqual(lineNumbersForRead('file.txt:1,4-5', 5), [1, 4, 5]);
  assert.deepEqual(lineNumbersForRead('file.txt:3-9', 5), [3, 4, 5]);
  assert.deepEqual(lineNumbersForRead('file.txt', 0), []);
});
