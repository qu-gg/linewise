import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, grantTrust } from './vscode-fixture.js';
import { setup } from './extension-setup.js';
import { transport } from './acp-fixture.js';

const vscode = await import('vscode');

type FakePanel = {
  receive(message: unknown): void;
  sent: unknown[];
  dispose(): void;
};

function fakePanels(): FakePanel[] {
  const panels: FakePanel[] = [];
  Object.assign(vscode.window, {
    createWebviewPanel: () => {
      let receive: ((message: unknown) => void) | undefined;
      let disposed: (() => void) | undefined;
      const panel = {
        title: '',
        webview: {
          html: '',
          postMessage: async (message: unknown) => {
            current.sent.push(message);
            return true;
          },
          onDidReceiveMessage: (handler: (message: unknown) => void) => {
            receive = handler;
            return { dispose() {} };
          },
        },
        onDidDispose: (handler: () => void) => {
          disposed = handler;
          return { dispose() {} };
        },
        reveal() {},
        dispose() {
          disposed?.();
        },
      };
      const current: FakePanel = {
        receive: (message) => receive?.(message),
        sent: [],
        dispose: () => panel.dispose(),
      };
      panels.push(current);
      return panel;
    },
  });
  return panels;
}

test('memory inspector routes scoped reads and destructive actions through the host', async (context) => {
  const host = await setup(context);
  await host.request({ type: 'connect' });
  const events: string[] = [];
  const panels = fakePanels();
  context.mock.method(vscode.window, 'showInputBox', async () => 'replacement-id');
  context.mock.method(vscode.window, 'showInformationMessage', async (message: string) => {
    events.push(`info:${message}`);
  });
  context.mock.method(vscode.window, 'showErrorMessage', async (message: string) => {
    events.push(`error:${message}`);
  });
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 20));

  await host.request({ type: 'memories' });
  assert.equal(panels.length, 1);
  const panel = panels[0]!;
  panel.receive({ type: 'ready' });
  const state = () => (panel.sent.at(-1) as { state: Record<string, any> }).state;

  async function openRow() {
    panel.receive({ type: 'search', query: 'query' });
    await tick();
    panel.receive({ type: 'select', id: 'abc123def456' });
    await tick();
    assert.match(String((state().detail as { content: string }).content), /full memory row/);
  }

  await openRow();
  fixture.onWarning = async () => 'Forget';
  panel.receive({ type: 'action', action: 'forget' });
  await tick();
  assert.match(String(state().message), /Memory forgotten/);

  await openRow();
  fixture.onWarning = async () => 'Invalidate';
  panel.receive({ type: 'action', action: 'invalidate' });
  await tick();
  assert.match(String(state().message), /Memory invalidated/);

  await openRow();
  fixture.onWarning = async () => 'Invalidate';
  panel.receive({ type: 'action', action: 'invalidate-replacement' });
  await tick();
  assert.match(String(state().message), /Memory invalidated/);

  fixture.onWarning = async () => 'Clear Memory';
  panel.receive({ type: 'action', action: 'clear' });
  await tick();
  assert.match(String(state().message), /Memory cleared/);

  transport.memoryStatus.searchable = false;
  await host.request({ type: 'memories' });
  await tick();
  assert.equal((state().items as unknown[]).length, 0);
  assert.equal(state().searchable as boolean, false);
  assert.equal(
    events.some((event) => event.includes('No local memory artifacts')),
    false,
  );
  transport.memoryStatus.searchable = true;
  await vscode.commands.executeCommand('omp.configureMemory');
  await tick();
  assert.equal(panels.length, 2);
  panels[1]!.receive({ type: 'ready' });
  assert.equal(
    fixture.commandCalls.some((call) => call.id === 'omp.configureMemory'),
    true,
  );
  grantTrust();
  await tick();
});

test('first-run memory offer dismisses without a modal and is remembered', async (context) => {
  const host = await setup(context);
  fixture.information = 'Not now';
  assert.ok(host.offerMemorySetup);
  await host.offerMemorySetup();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  assert.equal(host.extensionContext.workspaceState.get('omp.memory.setupDismissed'), true);
  assert.deepEqual(fixture.warnings, []);
});
