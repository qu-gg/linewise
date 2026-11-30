import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertHostUri,
  canonicalHostPath,
  canonicalRemotePath,
  hostLabel,
  hostStorageKey,
  hostUriKey,
  identifyHost,
  isHostPathInside,
} from '../host-identity.js';

const uri = (scheme: string, authority: string, target: string) => ({
  scheme,
  authority,
  path: target,
});
const fileRoot = uri('file', '', '/workspace');
const fileStorage = uri('file', '', '/storage');
const remoteRoot = uri('vscode-remote', 'ssh-remote+fixture', '/workspace');
const remoteStorage = uri('vscode-remote', 'ssh-remote+fixture', '/storage');

test('local and remote identities are derived from the window, roots and storage', () => {
  assert.deepEqual(identifyHost({ roots: [fileRoot], storage: [fileStorage, fileStorage] }), {
    kind: 'local',
  });
  assert.deepEqual(
    identifyHost({
      remoteName: 'ssh-remote',
      roots: [remoteRoot],
      storage: [remoteStorage, remoteStorage],
    }),
    { kind: 'remote', remoteName: 'ssh-remote', authority: 'ssh-remote+fixture' },
  );
  assert.deepEqual(identifyHost({ remoteName: 'ssh-remote', storage: [remoteStorage] }), {
    kind: 'remote',
    remoteName: 'ssh-remote',
    authority: 'ssh-remote+fixture',
  });
  assert.deepEqual(
    identifyHost({
      roots: [fileRoot],
      storage: [uri('vscode-userdata', '', '/storage')],
    }),
    { kind: 'local' },
  );
  assert.deepEqual(identifyHost({ roots: [] }), { kind: 'local' });
  assert.deepEqual(
    identifyHost({
      remoteName: 'ssh-remote',
      roots: [uri('vscode-remote', 'ssh-remote', '/workspace')],
    }),
    { kind: 'remote', remoteName: 'ssh-remote', authority: 'ssh-remote' },
  );
});

test('mixed, foreign and ambiguous host identities fail before any host work', () => {
  for (const input of [
    {
      remoteName: 'ssh-remote',
      roots: [remoteRoot, uri('vscode-remote', 'ssh-remote+other', '/other')],
    },
    {
      remoteName: 'wsl',
      roots: [uri('vscode-remote', 'ssh-remote+fixture', '/workspace')],
    },
    { remoteName: 'ssh-remote', roots: [fileRoot], storage: [fileStorage] },
    { roots: [remoteRoot], storage: [remoteStorage] },
    {
      remoteName: 'ssh-remote',
      roots: [remoteRoot],
      storage: [uri('file', '', '/storage')],
    },
    {
      remoteName: 'ssh-remote',
      roots: [remoteRoot],
      storage: [uri('vscode-remote', 'ssh-remote+other', '/storage')],
    },
    { remoteName: 'ssh-remote+fixture', roots: [remoteRoot] },
    { roots: [uri('memfs', '', '/virtual')] },
    {
      remoteName: 'ssh-remote',
      roots: [remoteRoot],
      storage: [uri('vscode-remote', 'ssh-remote+bad/host', '/storage')],
    },
  ])
    assert.throws(() => identifyHost(input));

  assert.throws(
    () => identifyHost({ remoteName: 'ssh-remote', roots: [remoteRoot, fileRoot] }),
    /vscode-remote workspace roots/,
  );
  assert.throws(() => identifyHost({ roots: [uri('memfs', '', '/virtual')] }), /filesystem roots/);
});

test('host labels and storage keys never erase the remote authority', () => {
  const local = identifyHost({ roots: [fileRoot] });
  const remote = identifyHost({ remoteName: 'ssh-remote', roots: [remoteRoot] });
  assert.equal(hostLabel(local), 'Local');
  assert.equal(hostLabel(remote), 'ssh-remote+fixture');
  assert.equal(hostStorageKey(local), 'local');
  assert.equal(hostStorageKey(remote), 'remote:ssh-remote:ssh-remote+fixture');
  assert.equal(
    hostLabel(
      identifyHost({ remoteName: 'wsl', roots: [uri('vscode-remote', 'wsl+Ubuntu', '/w')] }),
    ),
    'wsl+Ubuntu',
  );
});

test('remote URI paths canonicalize spaces, Unicode, trailing slashes and case', () => {
  assert.equal(canonicalRemotePath('/workspace/a%20b.txt'), '/workspace/a b.txt');
  assert.equal(canonicalRemotePath('/workspace/a b.txt'), '/workspace/a b.txt');
  assert.equal(canonicalRemotePath('/workspace/cafe\u0301'), '/workspace/caf\u00e9');
  assert.equal(canonicalRemotePath('/workspace//folder///file.txt'), '/workspace/folder/file.txt');
  assert.equal(canonicalRemotePath('/workspace/folder/'), '/workspace/folder');
  assert.equal(canonicalRemotePath('/'), '/');
  assert.notEqual(
    canonicalRemotePath('/workspace/File.txt'),
    canonicalRemotePath('/workspace/file.txt'),
  );
  assert.equal(canonicalHostPath('/workspace/a%20b.txt', 'local'), '/workspace/a b.txt');
});

test('remote URI canonicalization rejects traversal, encoded separators and malformed paths', () => {
  for (const target of [
    'relative/path',
    '/workspace/../outside',
    '/workspace/%2e%2e/outside',
    '/workspace/a%2fb',
    '/workspace/a%5cb',
    '/workspace/a%00b',
    '/workspace/a%zzb',
    '/workspace/back\\slash',
    '/workspace/\0nul',
  ])
    assert.throws(() => canonicalRemotePath(target));
});

test('host URI keys refuse foreign authorities and compare canonical remote paths', () => {
  const remote = identifyHost({ remoteName: 'ssh-remote', roots: [remoteRoot] });
  assert.throws(
    () =>
      assertHostUri(
        remote,
        uri('vscode-remote', 'ssh-remote+other', '/workspace/file.txt'),
        'session root',
      ),
    /ssh-remote\+fixture/,
  );
  assert.throws(() => assertHostUri(remote, fileRoot, 'session root'), /file:\/workspace/);
  const local = identifyHost({ roots: [fileRoot] });
  assert.throws(() => assertHostUri(local, remoteRoot, 'session root'), /vscode-remote/);

  const canonical = hostUriKey(
    remote,
    uri('vscode-remote', 'ssh-remote+fixture', '/workspace/a%20b/'),
  );
  assert.equal(
    canonical,
    hostUriKey(remote, uri('vscode-remote', 'ssh-remote+fixture', '/workspace/a b')),
  );
  assert.notEqual(
    canonical,
    hostUriKey(remote, uri('vscode-remote', 'ssh-remote+fixture', '/workspace/A b')),
  );
  assert.equal(hostUriKey(local, fileRoot), 'file:///workspace');
});

test('workspace scope is path-segment based, not string-prefix based', () => {
  assert.equal(isHostPathInside('/workspace', '/workspace/file.txt'), true);
  assert.equal(isHostPathInside('/workspace', '/workspace'), true);
  assert.equal(isHostPathInside('/workspace', '/workspace-evil/file.txt'), false);
  assert.equal(isHostPathInside('/workspace', '/workspace/../outside'), false);
  assert.equal(isHostPathInside('/workspace', '/outside'), false);
});
