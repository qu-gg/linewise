import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { Uri } from './vscode-fixture.js';

register(new URL('./vscode-loader.js', import.meta.url), import.meta.url);
const { ChatView } = await import('../chat-view.js');

test('a transient webview post failure does not cancel live approvals', async () => {
  let cancelled = 0;
  const chat = new ChatView(
    { subscriptions: [], extensionUri: Uri.file('/workspace') as never },
    { appendLine: () => {} } as never,
    () => ({}),
    async () => {},
  );
  const internals = chat as unknown as {
    view: unknown;
    approvals: { cancel: () => void };
    questions: { cancel: () => void };
  };
  internals.approvals = { cancel: () => cancelled++ };
  internals.questions = { cancel: () => cancelled++ };
  internals.view = { visible: false, webview: { postMessage: async () => false } };
  chat.post({ v: 1, type: 'state' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cancelled, 0);
  chat.dispose();
});
