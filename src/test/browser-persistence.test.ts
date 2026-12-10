import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';
import { SessionBrowser } from '../browser.js';
import { engine, nativeBrowserTool } from './browser-fixture.js';
import { fixture, reset, Uri } from './vscode-fixture.js';
register(new URL('./vscode-loader.js', import.meta.url), import.meta.url);
const { HostTools } = await import('../host-tools.js');

test('an aborted prompt action keeps the owned page open', async (context) => {
  engine(context);
  const browser = new SessionBrowser();
  context.after(() => browser.revoke());
  const opened = JSON.parse(
    await browser.execute(
      'session/root',
      { action: 'open', url: 'https://example.com' },
      { signal: new AbortController().signal, approve: async () => true },
    ),
  );
  const abort = new AbortController();
  let entered!: () => void;
  const started = new Promise<void>((resolve) => (entered = resolve));
  const pending = browser.execute(
    'session/root',
    { action: 'navigate', pageId: opened.pageId, url: 'https://example.com/next' },
    {
      signal: abort.signal,
      approve: async (_request, signal) => {
        entered();
        await new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true }),
        );
        return true;
      },
    },
  );
  await started;
  abort.abort();
  await assert.rejects(pending, /abort/i);
  const pages = JSON.parse(
    await browser.execute(
      'session/root',
      { action: 'pages' },
      { signal: new AbortController().signal, approve: async () => false },
    ),
  );
  assert.deepEqual(pages.pages, [{ pageId: opened.pageId, url: 'https://example.com' }]);
});

test('a failed prompt preserves the owned page and large screenshot transport', async (context) => {
  reset();
  const { state } = engine(context);
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'omp-browser-persist-'));
  context.after(() => rm(cwd, { recursive: true, force: true }));
  fixture.roots = [{ name: 'workspace', uri: Uri.file(cwd), index: 0 }];
  const privateRoot = path.join(cwd, 'private');
  await mkdir(privateRoot, { recursive: true });
  const previous = process.env.VS_OMP_ARTIFACTS_ROOT;
  process.env.VS_OMP_ARTIFACTS_ROOT = privateRoot;
  context.after(() => {
    if (previous === undefined) delete process.env.VS_OMP_ARTIFACTS_ROOT;
    else process.env.VS_OMP_ARTIFACTS_ROOT = previous;
  });
  const tool = nativeBrowserTool();
  const abort = new AbortController();
  const invoke = async (input: unknown) =>
    tool.execute(randomUUID(), input, abort.signal, undefined, {
      cwd,
      sessionManager: { getSessionId: () => 'browser-persist' },
    }) as Promise<{ content: { type: string; text?: string; data?: string }[] }>;
  const tools = new HostTools(
    { normalize: async (_target, content) => content },
    { read: async () => '', write: async () => {} },
    path.join(privateRoot, 'mutations'),
    async () => true,
  );
  context.after(() => tools.finish());
  let pageId = '';
  const scope = {
    sessionId: 'browser-persist',
    owner: 'browser-owner',
    cwd,
    signal: abort.signal,
    valid: () => true,
  };
  await tools.run(scope, async () => {
    const opened = await invoke({ action: 'open', url: 'https://example.com' });
    pageId = JSON.parse(opened.content[0]!.text!).pageId;
    state.image = Buffer.alloc(700 * 1024);
    const image = await invoke({ action: 'screenshot', pageId });
    assert.equal(image.content[0]!.type, 'image');
    assert.equal(image.content[0]!.data, state.image.toString('base64'));
  });
  await assert.rejects(
    tools.run(scope, async () => {
      throw new Error('Prompt failed');
    }),
    /Prompt failed/,
  );
  assert.equal(tools.browserUrl(), 'https://example.com');
  await tools.run(scope, async () => {
    const read = await invoke({ action: 'read', pageId });
    assert.match(read.content[0]!.text!, /Untrusted fixture/);
  });
  await tools.finish();
  assert.equal(tools.browserUrl(), undefined);
  assert.equal(state.closed, true);
});
