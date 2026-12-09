import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';
import { exchangeMutations } from '../mutations.js';
import { fixture, reset, Uri } from './vscode-fixture.js';

register(new URL('./vscode-loader.js', import.meta.url), import.meta.url);
const { HostTools } = await import('../host-tools.js');

test('memory writes wait for one host approval and Skip blocks the mutation', async (context) => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'omp-memory-approval-'));
  context.after(() => rm(cwd, { recursive: true, force: true }));
  reset();
  fixture.roots = [{ name: 'workspace', uri: Uri.file(cwd), index: 0 }];
  const decisions: Array<{ kind: string; title: string; details: string }> = [];
  let allow = true;
  const directory = path.join(cwd, 'private', 'mutations');
  const tools = new HostTools(
    { normalize: async (_target, content) => content },
    { read: async () => '', write: async () => {} },
    directory,
    async (prompt) => {
      decisions.push({ kind: prompt.kind, title: prompt.title, details: prompt.details });
      return allow;
    },
    undefined,
    undefined,
    undefined,
    {
      requested: 'mnemopi',
      effective: 'mnemopi',
      source: 'workspace',
      available: true,
      scope: 'per-project',
      autoRetain: false,
      tools: { retain: true, recall: true, memoryEdit: true, reflect: false, learn: false },
    },
  );
  const abort = new AbortController();
  const scope = {
    sessionId: 'memory-session',
    owner: 'memory-owner',
    cwd,
    signal: abort.signal,
    valid: () => true,
  };

  await tools.run(scope, async () => {
    await exchangeMutations(directory, [
      { op: 'memory', request: { tool: 'retain', items: [{ content: 'remember this' }] } },
    ]);
  });
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0]!.kind, 'memory');
  assert.equal(decisions[0]!.title, 'Allow Memory Changes?');
  assert.match(decisions[0]!.details, /Backend: mnemopi/);
  assert.match(decisions[0]!.details, /Scope: per-project/);

  allow = false;
  await assert.rejects(
    tools.run(scope, async () => {
      await exchangeMutations(directory, [
        { op: 'memory', request: { tool: 'memory_edit', op: 'forget', id: 'abc123' } },
      ]);
    }),
    /not approved/,
  );
  assert.equal(decisions.length, 2);

  allow = true;
  abort.abort(new Error('Stopped after approval'));
  await tools.finish();
});

test('YOLO executes memory writes without a card and ask mode prompts again', async (context) => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'omp-memory-yolo-'));
  context.after(() => rm(cwd, { recursive: true, force: true }));
  reset();
  fixture.roots = [{ name: 'workspace', uri: Uri.file(cwd), index: 0 }];
  const decisions: string[] = [];
  const directory = path.join(cwd, 'private', 'mutations');
  const tools = new HostTools(
    { normalize: async (_target, content) => content },
    { read: async () => '', write: async () => {} },
    directory,
    async (prompt) => {
      decisions.push(prompt.title);
      return true;
    },
    undefined,
    undefined,
    undefined,
    {
      requested: 'mnemopi',
      effective: 'mnemopi',
      source: 'workspace',
      available: true,
      scope: 'per-project',
      autoRetain: false,
      tools: { retain: true, recall: true, memoryEdit: true, reflect: false, learn: false },
    },
  );
  const abort = new AbortController();
  const scope = {
    sessionId: 'memory-yolo-session',
    owner: 'memory-yolo-owner',
    cwd,
    signal: abort.signal,
    valid: () => true,
  };

  tools.setPermissions('yolo', true);
  await tools.run(scope, async () => {
    await exchangeMutations(directory, [
      { op: 'memory', request: { tool: 'retain', items: [{ content: 'remember this' }] } },
    ]);
  });
  await tools.run(scope, async () => {
    await exchangeMutations(directory, [
      { op: 'memory', request: { tool: 'memory_edit', op: 'forget', id: 'abc123' } },
    ]);
  });
  assert.deepEqual(decisions, []);

  tools.setPermissions('ask');
  await tools.run(scope, async () => {
    await exchangeMutations(directory, [
      { op: 'memory', request: { tool: 'retain', items: [{ content: 'ask again' }] } },
    ]);
  });
  assert.deepEqual(decisions, ['Allow Memory Changes?']);

  abort.abort(new Error('Stopped after YOLO memory test'));
  await tools.finish();
});
