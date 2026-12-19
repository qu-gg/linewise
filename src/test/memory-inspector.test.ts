import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { register } from 'node:module';
import * as vscode from './vscode-fixture.js';
import { installPanels, type PanelFixture } from './panel-harness.js';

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

function lastState(panel: PanelFixture) {
  return (panel.webview.sent.at(-1) as { state: Record<string, unknown> }).state;
}

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

test('memory inspector reports an unavailable backend and opens settings when off', async (context: TestContext) => {
  const panels = installPanels(context, vscode as never);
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
  assert.equal(panels.length, 0);

  vscode.fixture.commandCalls.length = 0;
  const off = new MemoryInspector(
    control({
      identity: () => ({
        owner: 'session-1',
        sessionId: 'session-1',
        backend: 'off',
        available: false,
        connected: true,
      }),
      status: async () => ({ backend: 'off', active: false, writable: false, searchable: false }),
    }) as never,
  );
  await off.show();
  assert.deepEqual(vscode.fixture.commandCalls.at(-1)?.id, 'omp.configureMemory');
});

test('memory inspector searches, inspects and acts inside one panel', async (context: TestContext) => {
  const panels = installPanels(context, vscode as never);
  context.mock.method(vscode.window, 'showWarningMessage', async () => 'Forget');
  context.mock.method(vscode.window, 'showInformationMessage', async () => undefined);
  const calls: string[] = [];
  const inspector = new MemoryInspector({
    ...control(),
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
  const [panel] = panels;
  assert.ok(panel);
  panel.receive({ type: 'ready' });
  assert.equal(lastState(panel).searchable, true);
  assert.match(String(lastState(panel).status), /Mnemopi/);

  panel.receive({ type: 'search', query: 'query' });
  await settle();
  assert.deepEqual(calls, ['search:query']);
  const results = lastState(panel).items as Array<{ id: string; label: string }>;
  assert.equal(results[0]?.id, item.id);
  assert.equal(results[0]?.label, item.content);

  panel.receive({ type: 'select', id: item.id });
  await settle();
  assert.deepEqual(calls, ['search:query', `inspect:${item.id}`]);
  assert.equal(lastState(panel).selectedId, item.id);
  const detail = lastState(panel).detail as { content: string; metadata: Array<[string, string]> };
  assert.equal(detail.content, item.content);
  assert.equal(
    detail.metadata.some(([key]) => key === 'ID'),
    true,
  );

  panel.receive({ type: 'action', action: 'forget' });
  await settle();
  assert.deepEqual(calls, ['search:query', `inspect:${item.id}`, `forget:${item.id}`]);
  assert.match(String(lastState(panel).message), /Memory forgotten/);
  assert.deepEqual(lastState(panel).items, []);
  assert.equal(lastState(panel).selectedId, undefined);
  assert.equal(lastState(panel).detail, undefined);
});

test('memory inspector opens settings from the panel and closes on identity change', async (context: TestContext) => {
  const panels = installPanels(context, vscode as never);
  let session = 'session-1';
  let backend = 'mnemopi';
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
  const [first] = panels;
  assert.ok(first);
  first.receive({ type: 'settings' });
  await settle();
  assert.equal(vscode.fixture.commandCalls.at(-1)?.id, 'omp.configureMemory');

  session = 'session-2';
  inspector.revalidate();
  await inspector.show();
  assert.equal(panels.length, 2);

  const changed = new MemoryInspector({
    ...control(),
    identity: () => ({
      owner: 'session-2',
      sessionId: 'session-2',
      backend: backend,
      available: true,
      connected: true,
    }),
  });
  await changed.show();
  assert.equal(panels.length, 3);
  backend = 'local';
  changed.revalidate();
  await changed.show();
  assert.equal(panels.length, 4);
});

test('memory inspector lists local artifacts and clears from the panel', async (context: TestContext) => {
  const panels = installPanels(context, vscode as never);
  context.mock.method(vscode.window, 'showWarningMessage', async () => 'Clear Memory');
  context.mock.method(vscode.window, 'showInformationMessage', async () => undefined);
  const calls: string[] = [];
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
  const [panel] = panels;
  assert.ok(panel);
  panel.receive({ type: 'ready' });
  assert.deepEqual(calls, ['files']);
  assert.equal(lastState(panel).searchable, false);
  const items = lastState(panel).items as Array<{ id: string }>;
  assert.equal(items[0]?.id, 'MEMORY.md');

  panel.receive({ type: 'select', id: 'MEMORY.md' });
  await settle();
  assert.match(String((lastState(panel).detail as { subtitle: string }).subtitle), /File-backed/);
  assert.equal(lastState(panel).selectedId, 'MEMORY.md');
  panel.receive({ type: 'action', action: 'clear' });
  await settle();
  assert.deepEqual(calls, ['files', 'clear']);
  assert.deepEqual(lastState(panel).items, []);
  assert.equal(lastState(panel).detail, undefined);
  assert.equal(lastState(panel).selectedId, undefined);
});

test('memory inspector reports invalidate failures inside the panel', async (context: TestContext) => {
  const panels = installPanels(context, vscode as never);
  context.mock.method(vscode.window, 'showInputBox', async () => 'replacement-id');
  context.mock.method(vscode.window, 'showWarningMessage', async () => 'Invalidate');
  const inspector = new MemoryInspector({
    ...control(),
    invalidate: async () => {
      throw new Error('replacement failed');
    },
  });
  await inspector.show();
  const [panel] = panels;
  assert.ok(panel);
  panel.receive({ type: 'ready' });
  panel.receive({ type: 'search', query: 'query' });
  await settle();
  panel.receive({ type: 'select', id: item.id });
  await settle();
  panel.receive({ type: 'action', action: 'invalidate-replacement' });
  await settle();
  assert.equal(lastState(panel).message, 'replacement failed');
});
