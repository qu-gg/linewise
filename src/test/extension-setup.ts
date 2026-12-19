import type { TestContext } from 'node:test';
import type { ExtensionContext } from 'vscode';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import { fixture, reset, Uri, view } from './vscode-fixture.js';
import { transport } from './acp-fixture.js';
import { OMP_TESTED_VERSION } from '../omp-version.js';

Object.assign(view, { show: () => {} });

register(new URL('./vscode-loader.js', import.meta.url), import.meta.url);
const vscode = await import('vscode');
const { activate, deactivate } = await import('../extension.js');

export interface RemoteSetup {
  remoteName: string;
  authority: string;
  root?: string;
}

function fixtureWorkspaceState(): ExtensionContext['workspaceState'] {
  const values = new Map<string, unknown>();
  return {
    get: (key: string, fallback?: unknown) => values.get(key) ?? fallback,
    update: async (key: string, value: unknown) => {
      values.set(key, value);
    },
    keys: () => [...values.keys()],
    setKeysForSync: () => undefined,
  } as unknown as ExtensionContext['workspaceState'];
}

function fixtureExtensionContext(
  storageUri: Uri,
  globalStorageUri: Uri,
): Pick<
  ExtensionContext,
  | 'subscriptions'
  | 'extensionMode'
  | 'storageUri'
  | 'globalStorageUri'
  | 'extensionUri'
  | 'workspaceState'
> {
  return {
    subscriptions: [],
    workspaceState: fixtureWorkspaceState(),
    extensionMode: vscode.ExtensionMode.Test,
    storageUri: storageUri as unknown as ExtensionContext['storageUri'],
    globalStorageUri: globalStorageUri as unknown as ExtensionContext['globalStorageUri'],
    extensionUri: vscode.Uri.file(process.cwd()),
  };
}

export async function setup(context: TestContext, remote?: RemoteSetup, seed?: unknown) {
  reset();
  transport.client = undefined;
  transport.clients.length = 0;
  transport.backend = 'local';
  Object.assign(transport, { scope: 'per-project', autoRecall: true, autoRetain: true });
  transport.version = OMP_TESTED_VERSION;
  transport.versionError = transport.configError = undefined;
  transport.models = undefined;
  transport.modelsError = undefined;
  transport.nextSessionId = undefined;
  transport.configOptions = undefined;
  transport.memoryStatus = { searchable: true, active: true };
  transport.launches.length = 0;
  transport.onPrompt = async () => {};
  transport.onStart = async () => {};
  transport.onCancel = () => {};
  transport.handoffSummary = undefined;
  transport.seedHandoff = undefined;
  transport.historyAvailable = undefined;
  transport.history = undefined;
  const directory = await mkdtemp(path.join(os.tmpdir(), 'omp-host-unit-'));
  const localRoot = path.join(directory, 'workspace');
  await mkdir(localRoot);
  let root = localRoot;
  let storage = path.join(directory, 'storage');
  let roots = [{ name: 'workspace', uri: Uri.file(localRoot), index: 0 }];
  let storageUri = Uri.file(storage);
  let globalStorageUri = Uri.file(storage);
  if (remote) {
    root = remote.root ?? path.join(directory, 'remote-workspace');
    await mkdir(root, { recursive: true });
    storage = path.join(directory, `storage-${remote.authority.replace(/[^A-Za-z0-9._-]/g, '_')}`);
    fixture.remoteName = remote.remoteName;
    fixture.remoteProfiles.set(remote.authority, {
      remoteName: remote.remoteName,
      root,
      storage,
    });
    roots = [
      {
        name: 'workspace',
        uri: Uri.from({
          scheme: 'vscode-remote',
          authority: remote.authority,
          path: root,
        }),
        index: 0,
      },
    ];
    storageUri = Uri.from({
      scheme: 'vscode-remote',
      authority: remote.authority,
      path: storage,
    });
    globalStorageUri = storageUri;
  }
  fixture.roots = roots;
  if (seed !== undefined) {
    await mkdir(storage, { recursive: true, mode: 0o700 });
    await writeFile(path.join(storage, 'state.json'), JSON.stringify(seed), { mode: 0o600 });
  }

  const extensionContext = fixtureExtensionContext(storageUri, globalStorageUri);
  const extension = await activate(extensionContext as ExtensionContext);
  fixture.provider!.resolveWebviewView(view);
  context.after(async () => {
    try {
      await deactivate();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  const request = (message: object) => extension.request!({ v: 1, ...message });
  return { ...extension, request, root, storage, directory, remote, extensionContext };
}

export async function pendingApproval(host: Awaited<ReturnType<typeof setup>>) {
  const deadline = Date.now() + 5000;
  while (!host.status()!.approval) {
    assert.ok(Date.now() < deadline, 'approval did not become visible');
    await tick();
  }
  return host.status()!.approval!;
}

export async function approveNext(host: Awaited<ReturnType<typeof setup>>) {
  const request = await pendingApproval(host);
  await host.request({ type: 'approval', id: request.id, decision: 'allow' });
}
