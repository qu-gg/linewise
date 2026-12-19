import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fixture, Uri, view } from './vscode-fixture.js';
import { setup } from './extension-setup.js';
import { OmpClient, transport } from './acp-fixture.js';
import { EXTENSION_HANDLER_TIMEOUT_MS } from '../extension-timeout.js';

test('host activation publishes a CSP-protected view and rejects untrusted sidebar actions', async (context) => {
  const host = await setup(context);
  assert.match(view.webview.html, /default-src 'none'/);
  assert.match(view.webview.html, /img-src data:;/);
  assert.doesNotMatch(view.webview.html, /img-src[^;]*(?:https?:|blob:|\*)/);
  assert.match(view.webview.html, /script-src 'nonce-/);
  assert.equal(host.status()!.connected, false);
  assert.equal(typeof fixture.commands.get('omp.configureMemory'), 'function');
  assert.equal(typeof fixture.commands.get('omp.toggleDictation'), 'function');
  await host.request({ type: 'dictationToggle' });
  assert.deepEqual(host.status()!.speech, { state: 'idle', text: '', autoSend: false });
  await assert.rejects(
    host.request({ type: 'prompt', text: '/vs-omp-history unsafe' }),
    /sidebar session/,
  );
  await assert.rejects(host.request({ type: 'prompt', text: '/fork' }), /sidebar session/);
  await assert.rejects(host.request({ type: 'arbitrary', path: '/private' }), /Invalid sidebar/);
  await assert.rejects(host.request({ type: 'link', href: 'file:///private.txt' }), /web or email/);
  await host.request({ type: 'link', href: 'https://example.com' });
  await host.request({ type: 'output' });
  assert.equal(fixture.outputShown, true);
  await host.request({ type: 'openFolder' });
  assert.ok(fixture.commandCalls.some((call) => call.id === 'vscode.openFolder'));
  await assert.rejects(host.request({ type: 'attach' }), /No active editor/);
  await assert.rejects(host.request({ type: 'review', id: 'unknown' }), /active session/);
});

test('host exposes opt-in dictation auto-send policy', async (context) => {
  const host = await setup(context);
  assert.equal(host.status()!.speech?.autoSend, false);
  fixture.configuration.set('omp.speech.autoSend', true);
  assert.equal(host.status()!.speech?.autoSend, true);
  await host.request({ type: 'connect' });
  assert.equal(host.status()!.speech?.autoSend, true);
});

test('host refuses untrusted, missing and unsupported workspace roots without retaining operation ownership', async (context) => {
  const host = await setup(context);
  fixture.trusted = false;
  await assert.rejects(host.request({ type: 'connect' }), /Trust this workspace/);
  fixture.trusted = true;
  const roots = fixture.roots;
  fixture.roots = [];
  await assert.rejects(host.request({ type: 'connect' }), /Open a workspace/);
  fixture.roots = [
    { name: 'virtual', uri: Uri.from({ scheme: 'memfs', path: '/virtual' }), index: 0 },
  ];
  await assert.rejects(host.request({ type: 'connect' }), /filesystem roots/);
  fixture.roots = roots;
  await host.request({ type: 'connect' });
  assert.equal(host.status()!.connected, true);
  assert.equal(host.status()!.busy, false);
  const generated = await readFile(path.join(host.storage, 'session-config.json'), 'utf8');
  const configuration = JSON.parse(generated);
  assert.deepEqual(configuration.tools, {
    xdev: false,
    approvalMode: 'write',
    approval: { task: 'allow' },
  });
  assert.deepEqual(configuration.bash, { direnv: 'off', autoBackground: { enabled: false } });
  assert.deepEqual(configuration.async, { enabled: false });
  assert.deepEqual(configuration.launch, { enabled: false });
  assert.equal(EXTENSION_HANDLER_TIMEOUT_MS, 2_147_483_647);
  assert.deepEqual(configuration.extensionHandlers, {
    toolCallTimeoutMs: EXTENSION_HANDLER_TIMEOUT_MS,
  });
  assert.ok(
    transport.started!.args.includes(
      'read,write,todo,retain,recall,memory_edit,edit,bash,task,grep,glob',
    ),
  );
  assert.equal(transport.started!.cwd, host.root);
});

test('host rejects unsupported memory backends with accurate errors', async (context) => {
  const host = await setup(context);
  transport.backend = 'remote-service';
  await assert.rejects(host.request({ type: 'connect' }), /Unsupported memory backend/);
  assert.equal(host.status()!.connecting, false);
  assert.equal(host.status()!.memory, undefined);
  transport.backend = 'hindsight';
  await assert.rejects(host.request({ type: 'connect' }), /Hindsight/);
  transport.backend = 'sharpshooter';
  await assert.rejects(host.request({ type: 'connect' }), /Sharpshooter/);
});

test('explicit workspace policy overrides an unsupported inherited backend', async (context) => {
  const host = await setup(context);
  transport.backend = 'hindsight';
  fixture.configuration.set('omp.memory.policy', 'project');
  await host.request({ type: 'connect' });
  const configuration = JSON.parse(
    await readFile(path.join(host.storage, 'session-config.json'), 'utf8'),
  );
  assert.equal(configuration.memory.backend, 'mnemopi');
  assert.deepEqual(host.status()!.memory, {
    requested: 'hindsight',
    effective: 'mnemopi',
    source: 'workspace',
    available: true,
    scope: 'per-project',
    autoRecall: true,
    autoRetain: true,
    tools: { retain: true, recall: true, memoryEdit: true, reflect: false, learn: false },
  });
});

test('off is a true disabled state and Linewise never writes OMP configuration', async (context) => {
  const host = await setup(context);
  transport.backend = 'off';
  await host.request({ type: 'connect' });
  const configuration = JSON.parse(
    await readFile(path.join(host.storage, 'session-config.json'), 'utf8'),
  );
  assert.equal(configuration.memory.backend, 'off');
  assert.equal(configuration.mnemopi, undefined);
  assert.deepEqual(host.status()!.memory, {
    requested: 'off',
    effective: 'off',
    source: 'omp',
    available: false,
    tools: { retain: false, recall: false, memoryEdit: false, reflect: false, learn: false },
  });
  const tools = transport.started!.args[transport.started!.args.indexOf('--tools') + 1];
  assert.equal(tools, 'read,write,todo,edit,bash,task,grep,glob');
  assert.equal(
    transport.launches.filter((launch) => launch.args[0] === 'config' && launch.args[1] !== 'get')
      .length,
    0,
  );
});

for (const backend of ['local', 'mnemopi'] as const) {
  test(`host reports ${backend} memory as requested and effective`, async (context) => {
    const host = await setup(context);
    transport.backend = backend;
    await host.request({ type: 'connect' });
    assert.deepEqual(host.status()!.memory, {
      requested: backend,
      effective: backend,
      source: 'omp',
      available: true,
      ...(backend === 'mnemopi'
        ? { scope: 'per-project', autoRecall: true, autoRetain: true }
        : {}),
      tools: { retain: true, recall: true, memoryEdit: true, reflect: false, learn: false },
    });
    await host.request({ type: 'disconnect' });
    assert.equal(host.status()!.memory, undefined);
  });
}

test('workspace policy overrides inherited backend, scope and auto flags', async (context) => {
  const host = await setup(context);
  transport.backend = 'off';
  fixture.configuration.set('omp.memory.policy', 'project-shared');
  fixture.configuration.set('omp.memory.autoRecall', false);
  await host.request({ type: 'connect' });
  const configuration = JSON.parse(
    await readFile(path.join(host.storage, 'session-config.json'), 'utf8'),
  );
  assert.equal(configuration.memory.backend, 'mnemopi');
  assert.equal(configuration.mnemopi.scoping, 'per-project-tagged');
  assert.equal(configuration.mnemopi.autoRecall, false);
  assert.equal(configuration.mnemopi.autoRetain, true);
  assert.equal(configuration.mnemopi.dbPath, undefined);
  assert.equal(configuration.mnemopi.bank, undefined);
  assert.deepEqual(host.status()!.memory, {
    requested: 'off',
    effective: 'mnemopi',
    source: 'workspace',
    available: true,
    scope: 'per-project-tagged',
    autoRecall: false,
    autoRetain: true,
    tools: { retain: true, recall: true, memoryEdit: true, reflect: false, learn: false },
  });
});

test('local-files policy is explicit and does not claim workspace isolation', async (context) => {
  const host = await setup(context);
  transport.backend = 'mnemopi';
  fixture.configuration.set('omp.memory.policy', 'local-files');
  await host.request({ type: 'connect' });
  const configuration = JSON.parse(
    await readFile(path.join(host.storage, 'session-config.json'), 'utf8'),
  );
  assert.equal(configuration.memory.backend, 'local');
  assert.equal(configuration.mnemopi, undefined);
  assert.deepEqual(host.status()!.memory, {
    requested: 'mnemopi',
    effective: 'local',
    source: 'workspace',
    available: true,
    tools: { retain: true, recall: true, memoryEdit: true, reflect: false, learn: false },
  });
});

test('host recovers from startup without an available model before accepting commands', async (context) => {
  const host = await setup(context);
  const start = OmpClient.prototype.start;
  context.after(() => {
    OmpClient.prototype.start = start;
  });
  OmpClient.prototype.start = async function (options) {
    await start.call(this, options);
    this.configOptions = [];
  };
  await assert.rejects(host.request({ type: 'connect' }), /model selector/);
  assert.equal(host.status()!.connecting, false);
  assert.equal(host.status()!.approval, undefined);
  OmpClient.prototype.start = start;
  await host.request({ type: 'connect' });
  assert.equal(host.status()!.connected, true);
});

test('host dictation reports download failure through progress and command toggle', async (context) => {
  const host = await setup(context);
  const originalFetch = globalThis.fetch;
  fixture.information = 'Download';
  globalThis.fetch = (async () => {
    throw new Error('offline');
  }) as typeof fetch;
  try {
    await assert.rejects(host.request({ type: 'dictationToggle' }), /offline/);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(host.status()!.speech?.state, 'idle');
  assert.ok(fixture.progress.length > 0);
  fixture.information = undefined;
  await fixture.commands.get('omp.toggleDictation')!();
  assert.ok(fixture.commandCalls.some((call) => call.id === 'omp.chat.focus'));
  assert.equal(host.status()!.speech?.state, 'idle');
});
