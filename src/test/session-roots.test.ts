import test from 'node:test';
import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { existingSessionFile, removeSessionRoots, sessionRoots } from '../session-roots.js';

test('existing session files resolve direct names and controller-qualified fallbacks', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'omp-session-file-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(path.join(directory, 'controller-session-3'), { recursive: true });
  await writeFile(path.join(directory, 'session.jsonl'), '{}', { mode: 0o600 });
  await writeFile(path.join(directory, 'controller-session-3', 'other.jsonl'), '{}', {
    mode: 0o600,
  });

  assert.equal(await existingSessionFile(directory, 'session.jsonl'), 'session.jsonl');
  assert.equal(
    await existingSessionFile(directory, path.join('controller-session-3', 'other.jsonl')),
    path.join('controller-session-3', 'other.jsonl'),
  );
  assert.equal(
    await existingSessionFile(directory, path.join('controller-session-3', 'session.jsonl')),
    'session.jsonl',
  );
  assert.equal(await existingSessionFile(directory, 'missing.jsonl'), undefined);
});

test('session-root cleanup removes only the retired controller slot', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'omp-session-roots-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const retired = await sessionRoots(directory, 'session-1');
  const live = await sessionRoots(directory, 'session-2');
  assert.equal(await removeSessionRoots(directory, 'session-1'), true);
  await assert.rejects(lstat(retired.control), /ENOENT/);
  assert.equal((await lstat(live.control)).isDirectory(), true);
  assert.equal(await removeSessionRoots(directory, 'session-1'), false);
  assert.equal(await removeSessionRoots(directory, 'primary'), false);
});
