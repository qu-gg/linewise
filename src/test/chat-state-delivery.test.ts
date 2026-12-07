import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { Uri } from './vscode-fixture.js';

register(new URL('./vscode-loader.js', import.meta.url), import.meta.url);
const { ChatView } = await import('../chat-view.js');

interface Message {
  type?: string;
  state?: { turns?: { blocks?: { status?: string }[] }[] };
}

const snapshot = () => ({
  sessionId: 'session',
  turnCount: 1,
  turns: [
    {
      id: 'turn',
      revision: 1,
      status: 'completed',
      blocks: [{ id: 'read', kind: 'tool', status: 'completed' }],
    },
  ],
});

function harness() {
  const messages: Message[] = [];
  const view = {
    visible: true,
    webview: {
      cspSource: 'test',
      options: {},
      html: '',
      asWebviewUri: (uri: unknown) => uri,
      onDidReceiveMessage: () => ({ dispose() {} }),
      postMessage: async (message: Message): Promise<boolean> => {
        messages.push(message);
        return false;
      },
    },
    onDidDispose: () => ({ dispose() {} }),
  };
  const chat = new ChatView(
    { subscriptions: [], extensionUri: Uri.file('/workspace') as never },
    { appendLine: () => {} } as never,
    snapshot,
    async () => {},
  );
  chat.resolve(view as never);
  return { chat, view, messages };
}

test('a state post that fails is resent by the next publish', async () => {
  const { chat, view, messages } = harness();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(messages.length, 1);
  view.webview.postMessage = async (message: Message) => {
    messages.push(message);
    return true;
  };
  chat.publish();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(messages.length, 2);
  assert.equal(messages.at(-1)?.type, 'state');
  chat.dispose();
});

test('a rejected state post is treated as undelivered', async () => {
  const { chat, view, messages } = harness();
  await new Promise((resolve) => setImmediate(resolve));
  view.webview.postMessage = async (message: Message) => {
    messages.push(message);
    throw new Error('View unavailable');
  };
  chat.publish();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(messages.length, 2);
  view.webview.postMessage = async (message: Message) => {
    messages.push(message);
    return true;
  };
  chat.publish();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(messages.length, 3);
  chat.dispose();
});
