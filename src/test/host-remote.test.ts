import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';
import {
  Document,
  FileType,
  fixture,
  remoteCanonicalizer,
  remoteFileText,
  reset,
  seedFile,
  seedRemoteFile,
  Uri,
} from './vscode-fixture.js';
import { setup } from './extension-setup.js';
import { transport } from './acp-fixture.js';
import { OMP_TESTED_VERSION } from '../omp-version.js';
import { hostStorageKey } from '../host-identity.js';

// `vscode` is a virtual module supplied by the loader hook. Static imports
// would resolve before the hook is registered.
register(new URL('./vscode-loader.js', import.meta.url), import.meta.url);
const vscode = await import('vscode');
const { WorkspaceFiles } = await import('../workspace.js');
const { PathGuard, ReviewJournal } = await import('../review.js');
const { initializeStorage } = await import('../storage-view.js');

beforeEach(reset);

const remote = { remoteName: 'ssh-remote', authority: 'ssh-remote+fixture' };
const remoteRoot = '/remote/workspace';

function remoteFiles(authority = remote.authority, root = remoteRoot) {
  return new WorkspaceFiles(vscode.Uri.from({ scheme: 'vscode-remote', authority, path: root }));
}

function registerProfile(authority = remote.authority, root = remoteRoot) {
  fixture.remoteName = remote.remoteName;
  fixture.remoteProfiles.set(authority, {
    remoteName: remote.remoteName,
    root,
    storage: '/remote/storage',
  });
}

test('simulated remote profile records authority in snapshot, preflight and session root', async (context) => {
  const host = await setup(context, false, remote);
  assert.equal(host.status()!.host, remote.authority);
  await fixture.commands.get('omp.preflight')!();
  assert.ok(fixture.logs.some((message) => message.includes(`host: ${remote.authority}`)));
  await host.request({ type: 'connect' });
  assert.equal(host.status()!.connected, true);
  const saved = host.storedState!().sessions[0]!;
  assert.equal(saved.root, `vscode-remote://${remote.authority}${host.root}`);
  assert.equal(transport.started!.cwd, host.root);
  assert.equal(host.status()!.host, remote.authority);
});

test('mixed, foreign and ambiguous remote identities refuse before exec, spawn or terminal creation', async (context) => {
  const host = await setup(context, false, remote);
  let terminals = 0;
  context.mock.method(vscode.window, 'createTerminal', () => {
    terminals++;
    throw new Error('unexpected terminal');
  });
  fixture.remoteProfiles.set('ssh-remote+other', {
    remoteName: 'ssh-remote',
    root: '/other',
    storage: '/other-storage',
  });
  fixture.roots = [
    fixture.roots[0]!,
    {
      name: 'other',
      uri: Uri.from({ scheme: 'vscode-remote', authority: 'ssh-remote+other', path: '/other' }),
      index: 1,
    },
  ];
  await assert.rejects(host.request({ type: 'connect' }), /Mixed remote authorities/);
  assert.equal(transport.launches.length, 0);
  assert.equal(transport.client, undefined);
  assert.equal(fixture.taskRuns.length, 0);

  fixture.roots = [fixture.roots[0]!];
  fixture.remoteName = 'wsl';
  await assert.rejects(
    host.request({ type: 'connect' }),
    /does not match workspace authority|requires vscode-remote/,
  );
  assert.equal(transport.launches.length, 0);

  fixture.remoteName = 'ssh-remote';
  fixture.roots = [{ name: 'local', uri: Uri.file(host.root), index: 0 }];
  await assert.rejects(
    host.request({ type: 'connect' }),
    /vscode-remote workspace roots|filesystem roots/,
  );
  assert.equal(transport.launches.length, 0);
  assert.equal(terminals, 0);
  assert.equal(fixture.taskRuns.length, 0);
});

test('remote discovery, version and auth failures name the host without a spawn fallback', async (context) => {
  const host = await setup(context, false, remote);
  transport.versionError = new Error('spawn omp ENOENT');
  await fixture.commands.get('omp.preflight')!();
  assert.ok(host.status()!.error.includes(remote.authority));
  assert.match(host.status()!.error, /could not be discovered/);

  transport.versionError = undefined;
  transport.version = '19.0.0';
  await fixture.commands.get('omp.preflight')!();
  assert.ok(host.status()!.error.includes(remote.authority));
  assert.match(host.status()!.error, /or newer/);

  transport.version = OMP_TESTED_VERSION;
  transport.configError = new Error('authentication required');
  await assert.rejects(host.request({ type: 'connect' }), (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    return message.includes(remote.authority) && /authentication required/.test(message);
  });
  assert.equal(host.status()!.connected, false);
  assert.equal(
    transport.launches.some((launch) => launch.kind === 'spawn'),
    false,
  );
});

test('remote storage is host-scoped, owner-only, and refuses a foreign host marker', async (context) => {
  const host = await setup(context, false, remote);
  assert.equal((await stat(host.storage)).mode & 0o777, 0o700);
  const markerFile = path.join(host.storage, 'host.json');
  assert.equal((await stat(markerFile)).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(await readFile(markerFile, 'utf8')), {
    version: 1,
    host: hostStorageKey({ kind: 'remote', ...remote }),
  });
  await host.request({ type: 'connect' });
  await host.request({ type: 'prompt', text: 'persist remote state' });
  assert.equal((await stat(path.join(host.storage, 'state.json'))).mode & 0o777, 0o600);
  const maintenance = fixture.commands.get('omp.deleteSession')! as () => Promise<void>;
  await assert.rejects(
    async () => maintenance(),
    /supported local Linux host; ssh-remote\+fixture/,
  );

  const foreign = await mkdtemp(path.join(os.tmpdir(), 'omp-remote-storage-'));
  context.after(() => rm(foreign, { recursive: true, force: true }));
  await writeFile(
    path.join(foreign, 'host.json'),
    JSON.stringify({
      version: 1,
      host: hostStorageKey({ kind: 'remote', ...remote }),
    }),
    { mode: 0o600 },
  );
  fixture.remoteProfiles.set('ssh-remote+other', {
    remoteName: 'ssh-remote',
    root: host.root,
    storage: foreign,
  });
  fixture.roots = [
    {
      name: 'other',
      uri: Uri.from({ scheme: 'vscode-remote', authority: 'ssh-remote+other', path: host.root }),
      index: 0,
    },
  ];
  const otherStorage = Uri.from({
    scheme: 'vscode-remote',
    authority: 'ssh-remote+other',
    path: foreign,
  });
  const otherContext = {
    ...host.extensionContext,
    storageUri: otherStorage as never,
    globalStorageUri: otherStorage as never,
  };
  await assert.rejects(
    initializeStorage(otherContext as never),
    /belongs to remote host 'ssh-remote\+fixture'/,
  );

  const localDirectory = path.join(host.directory, 'local-storage');
  fixture.remoteName = undefined;
  fixture.remoteProfiles.clear();
  fixture.roots = [{ name: 'local', uri: Uri.file(host.root), index: 0 }];
  const localStore = await initializeStorage({
    ...host.extensionContext,
    storageUri: Uri.file(localDirectory) as never,
    globalStorageUri: Uri.file(localDirectory) as never,
  } as never);
  assert.equal(localStore.directory, localDirectory);
  assert.notEqual(localStore.directory, host.storage);
  assert.equal(
    JSON.parse(await readFile(path.join(localDirectory, 'host.json'), 'utf8')).host,
    'local',
  );
});

test('remote review isolates remote bytes and refuses dirty, outside, traversal and dangling targets', async () => {
  registerProfile();
  const target = `${remoteRoot}/file.txt`;
  seedRemoteFile(remote.authority, target, 'before\r\n');
  seedFile(target, 'local sentinel');
  const files = remoteFiles();
  const guard = new PathGuard([remoteRoot], [], remoteCanonicalizer(remote.authority));
  assert.equal(await files.normalize(target, 'first\nsecond'), 'first\r\nsecond');
  const saved: unknown[] = [];
  const journal = new ReviewJournal(
    files,
    guard,
    async () => false,
    async (changes) => {
      saved.length = 0;
      saved.push(...structuredClone(changes));
    },
  );

  await journal.write('session', target, 'after\r\n');
  assert.equal(remoteFileText(remote.authority, target), 'after\r\n');
  assert.equal(new TextDecoder().decode(fixture.disk.get(target)!.bytes), 'local sentinel');
  const change = journal.list('session')[0]!;
  assert.equal(change.state, 'pending');
  assert.ok(saved.length === 1);

  fixture.documents.push(
    new Document(
      Uri.from({ scheme: 'vscode-remote', authority: remote.authority, path: target }),
      'dirty remote',
    ),
  );
  await assert.rejects(journal.delete('session', target), /dirty buffer/);
  assert.equal(remoteFileText(remote.authority, target), 'after\r\n');
  fixture.documents.length = 0;

  seedRemoteFile(remote.authority, target, 'external');
  await assert.rejects(journal.keep(change.id), /newer user or external changes/);
  assert.equal(journal.list('session')[0]!.state, 'conflict');

  await assert.rejects(
    journal.write('session', '/remote/outside.txt', 'outside'),
    /Outside-workspace write/,
  );
  assert.equal(remoteFileText(remote.authority, '/remote/outside.txt'), undefined);
  await assert.rejects(
    journal.write('session', `${remoteRoot}/../outside.txt`, 'outside'),
    /traversal/,
  );
  seedRemoteFile(
    remote.authority,
    `${remoteRoot}/dangling`,
    '',
    FileType.SymbolicLink,
    '/remote/missing',
  );
  await assert.rejects(journal.read(`${remoteRoot}/dangling`), /dangling symbolic link/);
  assert.equal(new TextDecoder().decode(fixture.disk.get(target)!.bytes), 'local sentinel');
});

test('remote pending review survives reconnect without touching local bytes', async (context) => {
  const host = await setup(context, false, remote);
  const target = path.join(host.root, 'pending.txt');
  seedRemoteFile(remote.authority, target, 'before');
  seedFile(target, 'local sentinel');
  await host.request({ type: 'connect' });
  transport.onPrompt = async () => {
    await transport.client!.handlers.write({
      sessionId: transport.client!.sessionId!,
      path: target,
      content: 'after',
    });
  };
  await host.request({ type: 'prompt', text: 'edit remotely' });
  const change = host.storedState!().changes.find((item) => item.path === target)!;
  assert.equal(change.state, 'pending');
  assert.equal(remoteFileText(remote.authority, target), 'after');
  assert.equal(new TextDecoder().decode(fixture.disk.get(target)!.bytes), 'local sentinel');
  await host.request({ type: 'disconnect' });
  await writeFile(
    path.join(host.storage, 'omp-sessions', `fixture_${change.sessionId}.jsonl`),
    'reconnect artifact',
  );
  await host.request({ type: 'connect' });
  assert.equal(host.storedState!().changes.find((item) => item.id === change.id)!.state, 'pending');
  assert.equal(remoteFileText(remote.authority, target), 'after');
  assert.equal(new TextDecoder().decode(fixture.disk.get(target)!.bytes), 'local sentinel');
  assert.equal(transport.launches.filter((launch) => launch.kind === 'spawn').length, 2);
});

test('stale remote requests cannot retarget a host or start a terminal after disconnect', async (context) => {
  const host = await setup(context, false, remote);
  await host.request({ type: 'connect' });
  const client = transport.client!;
  const sessionId = client.sessionId!;
  let terminals = 0;
  context.mock.method(vscode.window, 'createTerminal', () => {
    terminals++;
    throw new Error('unexpected terminal');
  });
  await host.request({ type: 'disconnect' });
  await assert.rejects(
    client.handlers.terminals!.create({
      sessionId,
      command: '/bin/sh',
      args: ['-c', 'true'],
      cwd: host.root,
    }),
    /No active prompt/,
  );
  assert.equal(terminals, 0);

  const launches = transport.launches.length;
  const otherStorage = path.join(host.directory, 'other-storage');
  fixture.remoteProfiles.set('ssh-remote+other', {
    remoteName: 'ssh-remote',
    root: host.root,
    storage: otherStorage,
  });
  fixture.roots = [
    {
      name: 'other',
      uri: Uri.from({ scheme: 'vscode-remote', authority: 'ssh-remote+other', path: host.root }),
      index: 0,
    },
  ];
  const otherUri = Uri.from({
    scheme: 'vscode-remote',
    authority: 'ssh-remote+other',
    path: otherStorage,
  });
  Object.assign(host.extensionContext, {
    storageUri: otherUri,
    globalStorageUri: otherUri,
  });
  let prompts = 0;
  transport.onPrompt = async () => {
    prompts++;
  };
  await assert.rejects(host.resume!(sessionId), /belongs to ssh-remote\+fixture|no longer open/);
  assert.equal(prompts, 0);
  assert.equal(transport.launches.length, launches);
  assert.equal(host.status()!.connected, false);
});
