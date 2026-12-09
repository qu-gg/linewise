import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';
import { SessionGrants } from '../session-grants.js';
import { engine, nativeBrowserTool } from './browser-fixture.js';
import { fixture, reset, Uri } from './vscode-fixture.js';

register(new URL('./vscode-loader.js', import.meta.url), import.meta.url);
const { HostTools } = await import('../host-tools.js');

async function noWrites(): Promise<never> {
  throw new Error('No writes');
}

async function harness(context: TestContext) {
  reset();
  const { state } = engine(context);
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'omp-browser-grant-'));
  const privateRoot = path.join(cwd, 'private');
  context.after(() => rm(cwd, { recursive: true, force: true }));
  fixture.roots = [{ name: 'workspace', uri: Uri.file(cwd), index: 0 }];
  const tool = nativeBrowserTool();
  const previous = process.env.VS_OMP_ARTIFACTS_ROOT;
  context.after(() => {
    if (previous === undefined) delete process.env.VS_OMP_ARTIFACTS_ROOT;
    else process.env.VS_OMP_ARTIFACTS_ROOT = previous;
  });
  process.env.VS_OMP_ARTIFACTS_ROOT = privateRoot;
  const invokeTextWith = (signal: AbortSignal) => async (input: unknown) =>
    (
      (await tool.execute(randomUUID(), input, signal, undefined, {
        cwd,
        sessionManager: { getSessionId: () => 'browser-grant' },
      })) as { content: { text?: string }[] }
    ).content[0]!.text!;
  const invokeWith = (signal: AbortSignal) => async (input: unknown) =>
    JSON.parse(await invokeTextWith(signal)(input)) as { pageId: string };
  const scopeWith = (signal: AbortSignal) => () => ({
    sessionId: 'browser-grant',
    owner: 'browser-grant-owner',
    cwd,
    signal,
    valid: () => true,
  });
  return { state, privateRoot, invokeWith, invokeTextWith, scopeWith };
}

test('browser session grants suppress later cards and Close Owned Browser revokes them', async (context) => {
  const { state, privateRoot, invokeWith, scopeWith } = await harness(context);
  const abort = new AbortController();
  const invoke = invokeWith(abort.signal);
  const grants = new SessionGrants();
  const approvals: string[] = [];
  const tools = new HostTools(
    { normalize: noWrites },
    { read: async () => '', write: noWrites },
    path.join(privateRoot, 'mutations'),
    async (prompt) => {
      approvals.push(prompt.title);
      return 'browser-session';
    },
    undefined,
    grants,
  );
  const scope = scopeWith(abort.signal);
  let pageId = '';
  await tools.run(scope(), async () => {
    pageId = (await invoke({ action: 'open', url: 'https://example.com' })).pageId;
  });
  assert.equal(grants.browserAllowed(), true);
  await tools.run(scope(), async () => {
    await invoke({ action: 'navigate', pageId, url: 'https://example.com/next' });
  });
  assert.deepEqual(approvals, ['Allow Owned Browser Action?']);
  await tools.closeBrowser();
  assert.equal(grants.browserAllowed(), false);
  await tools.run(scope(), async () => {
    await invoke({ action: 'open', url: 'https://example.com/again' });
  });
  assert.deepEqual(approvals, ['Allow Owned Browser Action?', 'Allow Owned Browser Action?']);
  abort.abort(new Error('Stopped browser grant test'));
  await tools.finish();
  assert.equal(state.closed, true);
});

test('YOLO skips browser cards while Allow All still prompts', async (context) => {
  const { privateRoot, invokeWith, scopeWith } = await harness(context);
  const abort = new AbortController();
  const invoke = invokeWith(abort.signal);
  const approvals: string[] = [];
  const grants = new SessionGrants();
  const tools = new HostTools(
    { normalize: noWrites },
    { read: async () => '', write: noWrites },
    path.join(privateRoot, 'mutations'),
    async (prompt) => {
      approvals.push(prompt.title);
      return true;
    },
    undefined,
    grants,
  );
  const scope = scopeWith(abort.signal);
  tools.setPermissions('all', true);
  let pageId = '';
  await tools.run(scope(), async () => {
    pageId = (await invoke({ action: 'open', url: 'https://example.com/all' })).pageId;
  });
  assert.equal(approvals.length, 1);
  tools.setPermissions('yolo', true);
  await tools.run(scope(), async () => {
    await invoke({ action: 'navigate', pageId, url: 'https://example.com/yolo' });
  });
  assert.equal(approvals.length, 1);
  assert.equal(grants.browserAllowed(), false);
  abort.abort(new Error('Stopped YOLO browser test'));
  await tools.finish();
});

test('browser show opens the owned browser view without a page or consent card', async (context) => {
  const { privateRoot, invokeTextWith, scopeWith } = await harness(context);
  const abort = new AbortController();
  const invoke = invokeTextWith(abort.signal);
  const approvals: string[] = [];
  let shown = 0;
  const tools = new HostTools(
    { normalize: noWrites },
    { read: async () => '', write: noWrites },
    path.join(privateRoot, 'mutations'),
    async (prompt) => {
      approvals.push(prompt.title);
      return true;
    },
    undefined,
    undefined,
    undefined,
    undefined,
    async () => {
      shown += 1;
    },
  );
  const scope = scopeWith(abort.signal);
  await tools.run(scope(), async () => {
    assert.match(await invoke({ action: 'show' }), /no open page/);
  });
  assert.equal(shown, 1);
  assert.deepEqual(approvals, []);
  assert.equal(tools.browserUrl(), undefined);
  abort.abort(new Error('Stopped show test'));
  await tools.finish();
});
