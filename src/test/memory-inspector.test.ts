import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { register } from 'node:module';
import * as vscode from './vscode-fixture.js';

register(new URL('./vscode-loader.js', import.meta.url), import.meta.url);
const { MemoryInspector } = await import('../memory-inspector.js');

const item = {
  id: 'abc123def456',
  content: 'full memory content',
  source: 'coding-agent-retain',
  timestamp: '2026-12-07T00:00:00Z',
  bank: 'project-bank',
  store: 'working' as const,
};

function control(overrides: Record<string, unknown> = {}) {
  const calls: string[] = [];
  return {
    calls,
    identity: () => ({
      owner: 'session-1',
      sessionId: 'session-1',
      backend: 'mnemopi',
      available: true,
      connected: true,
    }),
    status: async () => {
      calls.push('status');
      return {
        backend: 'mnemopi',
        active: true,
        writable: true,
        searchable: true,
        scope: 'per-project',
      };
    },
    search: async (query: string) => {
      calls.push(`search:${query}`);
      return [item];
    },
    inspect: async (id: string) => {
      calls.push(`inspect:${id}`);
      return item;
    },
    files: async () => {
      calls.push('files');
      return [];
    },
    forget: async (id: string) => {
      calls.push(`forget:${id}`);
      return { status: 'deleted' as const };
    },
    invalidate: async (id: string, replacement?: string) => {
      calls.push(`invalidate:${id}:${replacement ?? ''}`);
      return { status: 'invalidated' as const };
    },
    clear: async () => {
      calls.push('clear');
    },
    ...overrides,
  };
}

function panels() {
  const posted: Array<Record<string, unknown>> = [];
  let receive: ((message: unknown) => void) | undefined;
  let disposed: (() => void) | undefined;
  let disposedCount = 0;
  const panel = {
    title: '',
    webview: {
      html: '',
      postMessage: async (message: Record<string, unknown>) => {
        posted.push(message);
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
      disposedCount++;
      disposed?.();
    },
  };
  Object.assign(vscode.window as object, { createWebviewPanel: () => panel });
  return {
    posted,
    ready: () => receive?.({ type: 'ready' }),
    action: (action: string) => receive?.({ type: 'action', action }),
    dispose: () => panel.dispose(),
    disposed: () => disposedCount,
  };
}

test('memory inspector reports an unavailable backend without opening a list', async (context: TestContext) => {
  const messages: string[] = [];
  context.mock.method(vscode.window, 'showInformationMessage', async (message: string) => {
    messages.push(message);
  });
  const inspector = new MemoryInspector(
    control({
      identity: () => ({
        owner: '',
        backend: 'off',
        available: false,
        connected: false,
      }),
    }) as never,
  );
  await inspector.show();
  assert.match(messages[0] ?? '', /start a session/);

  const off = new MemoryInspector(
    control({
      identity: () => ({
        owner: 'session-1',
        sessionId: 'session-1',
        backend: 'off',
        available: false,
        connected: true,
      }),
    }) as never,
  );
  await off.show();
  assert.match(messages[1] ?? '', /off or unavailable/);
});

test('memory inspector searches, inspects, renders and forgets after confirmation', async (context: TestContext) => {
  const panel = panels();
  const calls: string[] = [];
  context.mock.method(vscode.window, 'showInputBox', async () => 'query');
  context.mock.method(vscode.window, 'showQuickPick', async () => {
    const inspector = control();
    return inspector
      .search('query')
      .then((items) => ({ label: items[0]!.content, item: items[0] }));
  });
  context.mock.method(vscode.window, 'showWarningMessage', async () => 'Forget');
  context.mock.method(vscode.window, 'showInformationMessage', async () => undefined);
  const base = control();
  const inspector = new MemoryInspector({
    ...base,
    search: async (query: string) => {
      calls.push(`search:${query}`);
      return [item];
    },
    inspect: async (id: string) => {
      calls.push(`inspect:${id}`);
      return item;
    },
    forget: async (id: string) => {
      calls.push(`forget:${id}`);
      return { status: 'deleted' as const };
    },
  });
  await inspector.show();
  assert.deepEqual(calls, ['search:query', `inspect:${item.id}`]);
  panel.ready();
  assert.equal(panel.posted.length, 1);
  const render = panel.posted[0]!;
  assert.equal(render.content, item.content);
  assert.equal(
    (render.metadata as Array<[string, string]>).some(([key]) => key === 'ID'),
    true,
  );
  panel.action('forget');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(calls, ['search:query', `inspect:${item.id}`, `forget:${item.id}`]);
  assert.equal(panel.disposed(), 1);
});

test('memory inspector closes the panel when the session identity changes', async (context: TestContext) => {
  const panel = panels();
  let session = 'session-1';
  context.mock.method(vscode.window, 'showInputBox', async () => 'query');
  context.mock.method(vscode.window, 'showQuickPick', async () => ({ label: item.content, item }));
  context.mock.method(vscode.window, 'showInformationMessage', async () => undefined);
  const inspector = new MemoryInspector({
    ...control(),
    identity: () => ({
      owner: session,
      sessionId: session,
      backend: 'mnemopi',
      available: true,
      connected: true,
    }),
  });
  await inspector.show();
  assert.equal(panel.disposed(), 0);
  session = 'session-2';
  inspector.revalidate();
  assert.equal(panel.disposed(), 1);
});

test('memory inspector lists local artifacts and clears after destructive confirmation', async (context: TestContext) => {
  const panel = panels();
  const calls: string[] = [];
  context.mock.method(vscode.window, 'showQuickPick', async () => ({
    label: 'MEMORY.md',
    file: { name: 'MEMORY.md', bytes: 2, content: '# Memory' },
  }));
  context.mock.method(vscode.window, 'showWarningMessage', async () => 'Clear Memory');
  context.mock.method(vscode.window, 'showInformationMessage', async () => undefined);
  const inspector = new MemoryInspector({
    ...control(),
    status: async () =>
      ({
        backend: 'local',
        active: true,
        writable: false,
        searchable: false,
        scope: 'per-project',
      }) as never,
    files: async () => {
      calls.push('files');
      return [{ name: 'MEMORY.md', bytes: 2, content: '# Memory' }];
    },
    clear: async () => {
      calls.push('clear');
    },
  });
  await inspector.show();
  assert.deepEqual(calls, ['files']);
  panel.ready();
  assert.equal(panel.posted.length, 1);
  assert.equal(panel.posted[0]!.subtitle, 'File-backed local memory artifact');
  panel.action('clear');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(calls, ['files', 'clear']);
});

test('memory inspector validates and reports invalidate failures', async (context: TestContext) => {
  const panel = panels();
  const calls: string[] = [];
  const inputs = ['query', 'query', 'replacement-id'];
  context.mock.method(vscode.window, 'showInputBox', async () => inputs.shift());
  context.mock.method(vscode.window, 'showQuickPick', async () => ({ label: 'row', item }));
  context.mock.method(vscode.window, 'showWarningMessage', async () => 'Invalidate');
  context.mock.method(vscode.window, 'showInformationMessage', async () => undefined);
  const errors: string[] = [];
  context.mock.method(vscode.window, 'showErrorMessage', async (message: string) => {
    errors.push(message);
  });
  const inspector = new MemoryInspector({
    ...control(),
    invalidate: async (id: string, replacement?: string) => {
      calls.push(`invalidate:${id}:${replacement ?? ''}`);
      if (replacement) throw new Error('replacement failed');
      return { status: 'invalidated' };
    },
  });
  await inspector.show();
  panel.ready();
  panel.action('invalidate');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(calls, [`invalidate:${item.id}:`]);

  const replacement = panels();
  await inspector.show();
  replacement.ready();
  replacement.action('invalidate-replacement');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(errors, ['replacement failed']);
});

test('memory inspector explains missing state without opening a panel', async (context: TestContext) => {
  const messages: string[] = [];
  context.mock.method(vscode.window, 'showInformationMessage', async (message: string) => {
    messages.push(message);
  });
  context.mock.method(vscode.window, 'showInputBox', async () => 'missing');
  context.mock.method(vscode.window, 'showQuickPick', async () => undefined);
  const inactive = new MemoryInspector({
    ...control(),
    status: async () =>
      ({
        backend: 'mnemopi',
        active: false,
        writable: false,
        searchable: false,
        message: 'Off',
      }) as never,
  });
  await inactive.show();
  assert.match(messages[0] ?? '', /Off/);

  const empty = new MemoryInspector({
    ...control(),
    search: async () => [],
  });
  await empty.show();
  assert.match(messages[1] ?? '', /No memories matched/);

  const cancelled = new MemoryInspector({ ...control() });
  await cancelled.show();
  cancelled.revalidate();
});
