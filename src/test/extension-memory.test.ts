import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, grantTrust } from './vscode-fixture.js';
import { setup } from './extension-setup.js';
import { transport } from './acp-fixture.js';

const vscode = await import('vscode');

function fakePanels(): Array<{
  action(action: string): void;
  ready(): void;
  dispose(): void;
}> {
  const panels: Array<{
    action(action: string): void;
    ready(): void;
    dispose(): void;
  }> = [];
  Object.assign(vscode.window, {
    createWebviewPanel: () => {
      let receive: ((message: unknown) => void) | undefined;
      let disposed: (() => void) | undefined;
      const panel = {
        title: '',
        webview: {
          html: '',
          postMessage: async () => true,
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
      panels.push({
        action: (action) => receive?.({ type: 'action', action }),
        ready: () => receive?.({ type: 'ready' }),
        dispose: () => panel.dispose(),
      });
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
  const answers = ['query'];
  context.mock.method(vscode.window, 'showInputBox', async () => answers.shift());
  context.mock.method(
    vscode.window,
    'showQuickPick',
    async (items: readonly { item?: unknown }[]) => items[0],
  );
  context.mock.method(vscode.window, 'showInformationMessage', async (message: string) => {
    events.push(`info:${message}`);
  });
  context.mock.method(vscode.window, 'showErrorMessage', async (message: string) => {
    events.push(`error:${message}`);
  });
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 20));

  await host.request({ type: 'memories' });
  assert.equal(panels.length, 1);
  panels[0]!.ready();
  fixture.onWarning = async () => 'Forget';
  panels[0]!.action('forget');
  await tick();

  answers.push('query');
  await host.request({ type: 'memories' });
  panels[1]!.ready();
  fixture.onWarning = async () => 'Invalidate';
  panels[1]!.action('invalidate');
  await tick();

  answers.push('query', 'abc123def456');
  await host.request({ type: 'memories' });
  panels[2]!.ready();
  fixture.onWarning = async () => 'Invalidate';
  panels[2]!.action('invalidate-replacement');
  await tick();
  panels[2]!.dispose();

  answers.push('query');
  await host.request({ type: 'memories' });
  panels[3]!.ready();
  fixture.onWarning = async () => 'Clear Memory';
  panels[3]!.action('clear');
  await tick();

  transport.memoryStatus.searchable = false;
  await host.request({ type: 'memories' });
  assert.ok(events.some((event) => event.includes('No local memory artifacts')));
  transport.memoryStatus.searchable = true;
  grantTrust();
  await tick();
});
