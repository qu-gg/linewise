import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { assertNotControlPath, controlRoots, isControlPath } from '../control-paths.js';
import { checkedReadPath } from '../file-policy.js';
import { PathGuard, ReviewJournal } from '../review.js';
import { SessionGrants } from '../session-grants.js';
import { fixture } from './review-fixture.js';

test('control roots are normalized and compared on canonical path boundaries', () => {
  const roots = controlRoots({
    VS_OMP_ARTIFACTS_ROOT: '/workspace/.omp/artifacts/',
    VS_OMP_STORAGE_ROOT: '/workspace/.vscode/data',
    VS_OMP_EXTENSION_ROOT: '/opt/linewise/',
  });
  assert.deepEqual(roots, [
    '/workspace/.omp/artifacts',
    '/workspace/.vscode/data',
    '/opt/linewise',
  ]);
  assert.equal(isControlPath('/workspace/.vscode/data/state.json', roots), true);
  assert.equal(isControlPath('/workspace/.vscode/data', roots), true);
  assert.equal(isControlPath('/workspace/.omp/artifacts/omp-sessions/file.jsonl', roots), true);
  assert.equal(isControlPath('/opt/linewise/dist/omp-guard.js', roots), true);
  assert.equal(isControlPath('/opt/linewise/dist/webview/main.js', roots), true);
  assert.equal(isControlPath('/workspace/src/extension.ts', roots), false);
  assert.equal(isControlPath('/workspace/.vscode/data-evil/state.json', roots), false);
  assert.equal(isControlPath('/opt/linewise-other/guard.js', roots), false);
  assert.equal(isControlPath('relative/state.json', roots), true);
  assert.equal(isControlPath('/workspace/.vscode/data/../src/file', roots), true);
  assert.throws(
    () => assertNotControlPath('/workspace/.vscode/data/state.json', roots),
    /control-plane|internal session artifacts/,
  );
  assert.deepEqual(controlRoots({ VS_OMP_STORAGE_ROOT: 'relative' }), []);
});

test('guards reject storage state and extension guard/webview paths from the environment', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'omp-control-'));
  const workspace = path.join(directory, 'workspace');
  const storage = path.join(directory, 'storage');
  const extension = path.join(directory, 'extension');
  const artifacts = path.join(storage, 'omp-sessions');
  await mkdir(workspace);
  await mkdir(storage);
  await mkdir(artifacts);
  await mkdir(path.join(extension, 'dist', 'webview'), { recursive: true });
  await writeFile(path.join(storage, 'state.json'), '{}');
  await writeFile(path.join(extension, 'dist', 'omp-guard.js'), '// guard');
  await writeFile(path.join(extension, 'dist', 'webview', 'main.js'), '// webview');
  await writeFile(path.join(artifacts, 'session.jsonl'), '{}');
  const previous = {
    artifacts: process.env.VS_OMP_ARTIFACTS_ROOT,
    storage: process.env.VS_OMP_STORAGE_ROOT,
    extension: process.env.VS_OMP_EXTENSION_ROOT,
  };
  process.env.VS_OMP_ARTIFACTS_ROOT = artifacts;
  process.env.VS_OMP_STORAGE_ROOT = storage;
  process.env.VS_OMP_EXTENSION_ROOT = extension;
  context.after(async () => {
    const restore = (key: string, value: string | undefined) => {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    };
    restore('VS_OMP_ARTIFACTS_ROOT', previous.artifacts);
    restore('VS_OMP_STORAGE_ROOT', previous.storage);
    restore('VS_OMP_EXTENSION_ROOT', previous.extension);
    await rm(directory, { recursive: true, force: true });
  });
  const guard = new PathGuard([workspace]);
  for (const target of [
    path.join(storage, 'state.json'),
    path.join(extension, 'dist', 'omp-guard.js'),
    path.join(extension, 'dist', 'webview', 'main.js'),
    path.join(artifacts, 'session.jsonl'),
    artifacts,
  ])
    await assert.rejects(guard.resolve(target), /control-plane|internal session artifacts/);
  await assert.rejects(
    checkedReadPath(path.join(storage, 'state.json'), workspace),
    /control-plane|internal session artifacts/,
  );
  const allowed = path.join(workspace, 'file.ts');
  assert.equal(
    (await guard.resolve(allowed)).path,
    path.join(await realpath(workspace), 'file.ts'),
  );
});

test('armed grants and approvals cannot bypass control paths on read, write, delete or move', async (context) => {
  const current = await fixture();
  context.after(current.cleanup);
  const storage = path.join(current.directory, 'storage');
  const extension = path.join(current.directory, 'extension');
  await mkdir(storage);
  await mkdir(path.join(extension, 'dist'), { recursive: true });
  await writeFile(path.join(storage, 'state.json'), '{}');
  await writeFile(path.join(extension, 'dist', 'omp-guard.js'), '// guard');
  const previousStorage = process.env.VS_OMP_STORAGE_ROOT;
  const previousExtension = process.env.VS_OMP_EXTENSION_ROOT;
  process.env.VS_OMP_STORAGE_ROOT = storage;
  process.env.VS_OMP_EXTENSION_ROOT = extension;
  context.after(() => {
    if (previousStorage === undefined) delete process.env.VS_OMP_STORAGE_ROOT;
    else process.env.VS_OMP_STORAGE_ROOT = previousStorage;
    if (previousExtension === undefined) delete process.env.VS_OMP_EXTENSION_ROOT;
    else process.env.VS_OMP_EXTENSION_ROOT = previousExtension;
  });
  const grants = new SessionGrants();
  grants.bind('session', 'owner');
  grants.grantRead();
  grants.grantWrite('all');
  let decisions = 0;
  const journal = new ReviewJournal(
    current.files,
    // Deliberately no control roots on the guard: the journal must still refuse.
    new PathGuard([current.root], []),
    async () => {
      decisions++;
      return true;
    },
    async () => {},
    [],
    { grants, tempRoot: current.directory },
  );
  const state = path.join(storage, 'state.json');
  const guardFile = path.join(extension, 'dist', 'omp-guard.js');
  for (const target of [state, guardFile]) {
    await assert.rejects(journal.read(target), /control-plane|internal session artifacts/);
    await assert.rejects(
      journal.write('session', target, 'changed'),
      /control-plane|internal session artifacts/,
    );
    await assert.rejects(
      journal.delete('session', target),
      /control-plane|internal session artifacts/,
    );
    current.data.set(target, 'source');
    await assert.rejects(
      journal.move('session', target, path.join(current.root, 'destination.txt')),
      /control-plane|internal session artifacts/,
    );
  }
  assert.equal(decisions, 0);
  assert.deepEqual(journal.list(), []);
});
