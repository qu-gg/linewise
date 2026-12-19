import test from 'node:test';
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { register } from 'node:module';
import * as vscode from './vscode-fixture.js';
import { installPanels } from './panel-harness.js';

register(new URL('./vscode-loader.js', import.meta.url), import.meta.url);
const { MemoryConfigurator } = await import('../memory-config.js');
const { fixture, reset, Uri } = await import('./vscode-fixture.js');

const workspace = {
  name: 'workspace',
  uri: Uri.file('/workspace'),
  index: 0,
};

function configurator(
  context: TestContext,
  { connected = false, presentation }: { connected?: boolean; presentation?: unknown } = {},
) {
  const panels = installPanels(context, vscode as never);
  let reconnects = 0;
  let dismissed = false;
  const view = new MemoryConfigurator({
    presentation: () => presentation as never,
    connected: () => connected,
    reconnect: async () => {
      reconnects += 1;
    },
    dismissed: () => dismissed,
    dismiss: async () => {
      dismissed = true;
    },
  });
  return {
    view,
    panels,
    get reconnects() {
      return reconnects;
    },
    get dismissed() {
      return dismissed;
    },
  };
}

test('first run opens one recommended setup panel and saves it', async (context: TestContext) => {
  reset();
  fixture.roots = [workspace];
  const configured = configurator(context, { connected: true });
  await configured.view.show();
  const panel = configured.panels[0]!;
  panel.receive({ type: 'ready' });
  const opened = panel.webview.sent.at(-1) as { state: { policy: string; autoRecall: boolean } };
  assert.equal(opened.state.policy, 'project');
  assert.equal(opened.state.autoRecall, true);

  panel.receive({
    type: 'apply',
    policy: 'project',
    autoRecall: true,
    autoRetain: true,
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(fixture.configuration.get('omp.memory.policy'), 'project');
  assert.equal(fixture.configuration.get('omp.memory.autoRecall'), true);
  assert.equal(fixture.configuration.get('omp.memory.autoRetain'), true);
  assert.equal(configured.reconnects, 1);
});

test('off and shared storage require one explicit confirmation', async (context: TestContext) => {
  reset();
  fixture.roots = [workspace];
  fixture.configuration.set('omp.memory.policy', 'project');
  fixture.approval = 'Turn off';
  const configured = configurator(context);
  await configured.view.show();
  const panel = configured.panels[0]!;
  panel.receive({ type: 'ready' });
  panel.receive({ type: 'apply', policy: 'off', autoRecall: false, autoRetain: false });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(fixture.configuration.get('omp.memory.policy'), 'off');
  assert.equal(fixture.warnings[0]?.message, 'Turn off memory for this workspace?');
  assert.equal(fixture.warnings[0]?.choices[0], 'Turn off');

  fixture.approval = undefined;
  fixture.warnings.length = 0;
  panel.receive({ type: 'apply', policy: 'profile-shared', autoRecall: true, autoRetain: true });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(fixture.configuration.get('omp.memory.policy'), 'off');
  assert.equal(fixture.warnings[0]?.message, 'Use shared memory storage for this workspace?');
});

test('cancelled confirmation leaves existing settings untouched', async (context: TestContext) => {
  reset();
  fixture.roots = [workspace];
  fixture.configuration.set('omp.memory.policy', 'project');
  fixture.approval = undefined;
  const configured = configurator(context);
  await configured.view.show();
  const panel = configured.panels[0]!;
  panel.receive({ type: 'ready' });
  panel.receive({ type: 'apply', policy: 'off', autoRecall: false, autoRetain: false });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(fixture.configuration.get('omp.memory.policy'), 'project');
  const last = panel.webview.sent.at(-1) as { type: string; message: string };
  assert.equal(last.type, 'cancelled');
});

test('first-run notification is non-modal and dismissible', async (context: TestContext) => {
  reset();
  fixture.roots = [workspace];
  fixture.information = 'Not now';
  const configured = configurator(context);
  await configured.view.offer();
  assert.equal(configured.dismissed, true);
  assert.deepEqual(fixture.warnings, []);
  assert.equal(configured.panels.length, 0);
});

test('first-run notification opens the setup panel', async (context: TestContext) => {
  reset();
  fixture.roots = [workspace];
  fixture.information = 'Set up memory';
  const configured = configurator(context);
  await configured.view.offer();
  assert.equal(configured.panels.length, 1);
  const panel = configured.panels[0]!;
  panel.receive({ type: 'ready' });
  const opened = panel.webview.sent.at(-1) as { state: { policy: string } };
  assert.equal(opened.state.policy, 'project');
});

test('an explicit policy suppresses the first-run offer', async (context: TestContext) => {
  reset();
  fixture.roots = [workspace];
  fixture.configuration.set('omp.memory.policy', 'inherit');
  fixture.information = 'Set up memory';
  const configured = configurator(context);
  await configured.view.offer();
  assert.equal(configured.panels.length, 0);
  assert.equal(configured.dismissed, false);
});

test('configuration refuses without a workspace folder', async (context: TestContext) => {
  reset();
  const configured = configurator(context);
  await configured.view.show();
  assert.match(fixture.warnings[0]?.message ?? '', /Open a workspace folder/);
  assert.equal(configured.panels.length, 0);
});

test('setup panel discloses that automatic retain bypasses the approval card', async (context: TestContext) => {
  reset();
  fixture.roots = [workspace];
  const configured = configurator(context, { connected: true });
  await configured.view.show();
  const panel = configured.panels[0]!;
  panel.receive({ type: 'ready' });
  assert.match(panel.webview.html, /Automatic saves bypass the per-write approval card/);
  assert.match(panel.webview.html, /manual memory writes still prompt/i);
});

test('effective summary keeps an explicit off state instead of reporting unavailable', async (context: TestContext) => {
  reset();
  fixture.roots = [workspace];
  const configured = configurator(context, {
    connected: true,
    presentation: {
      requested: 'off',
      effective: 'off',
      source: 'workspace',
      available: false,
      tools: { retain: false, recall: false, memoryEdit: false, reflect: false, learn: false },
    },
  });
  await configured.view.show();
  const panel = configured.panels[0]!;
  panel.receive({ type: 'ready' });
  const opened = panel.webview.sent.at(-1) as {
    state: { effective: string; available: boolean };
  };
  assert.equal(opened.state.available, false);
  assert.match(opened.state.effective, /Effective: off/);
  assert.doesNotMatch(opened.state.effective, /Unavailable/);
});
