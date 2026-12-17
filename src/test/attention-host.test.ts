import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { register } from 'node:module';
import { setImmediate as tick } from 'node:timers/promises';
import { fixture, reset, view, window } from './vscode-fixture.js';
import type { SystemDelivery, SystemNotificationOptions } from '../system-notifications.js';

register(new URL('./vscode-loader.js', import.meta.url), import.meta.url);
const vscode = await import('vscode');
const { ChatView } = await import('../chat-view.js');
beforeEach(reset);
function create(
  systemNotify?: (
    payload: { title: string; body: string },
    options?: SystemNotificationOptions,
  ) => Promise<SystemDelivery>,
) {
  const state = {
    sessionId: 'owner',
    turns: [] as { id: string; status: string }[],
    busy: false,
    approval: undefined as { id: string } | undefined,
    question: undefined as { id: string } | undefined,
  };
  const output = vscode.window.createOutputChannel('OMP');
  const chat = new ChatView(
    { subscriptions: [], extensionUri: vscode.Uri.file('/extension') },
    output,
    () => state,
    async () => {},
    undefined,
    undefined,
    undefined,
    undefined,
    systemNotify,
  );
  chat.resolve({ ...view, show: () => {} } as never);
  return { chat, state, output };
}

test('default auto delivery sends one fixed OS notification without a workbench toast', async (context) => {
  const shown: string[][] = [];
  context.mock.method(window, 'showInformationMessage', async (text: string, action: string) => {
    shown.push([text, action]);
    return action;
  });
  const notes: { title: string; body: string }[] = [];
  const { chat, state } = create(async (payload) => {
    notes.push(payload);
    return 'delivered';
  });
  state.approval = { id: 'approval' };
  chat.publish();
  await tick();
  assert.deepEqual(notes, [{ title: 'Linewise', body: 'Need approval' }]);
  assert.deepEqual(shown, []);
  chat.dispose();
});

test('sound option is forwarded only when enabled', async (context) => {
  context.mock.method(window, 'showInformationMessage', async () => undefined);
  const sounds: (boolean | undefined)[] = [];
  const { chat, state } = create(async (_payload, options) => {
    sounds.push(options?.sound);
    return 'delivered';
  });
  state.approval = { id: 'approval' };
  chat.publish();
  await tick();
  fixture.configuration.set('omp.notifications.sound', true);
  state.question = { id: 'question' };
  chat.publish();
  await tick();
  assert.deepEqual(sounds, [false, true]);
  chat.dispose();
});

test('auto delivery falls back to the workbench toast on unsupported platforms without logging', async (context) => {
  const shown: string[][] = [];
  context.mock.method(window, 'showInformationMessage', async (text: string, action: string) => {
    shown.push([text, action]);
    return undefined;
  });
  const { chat, state, output } = create(async () => 'unsupported');
  const logs: string[] = [];
  context.mock.method(output, 'appendLine', (text: string) => logs.push(text));
  state.approval = { id: 'approval' };
  chat.publish();
  await tick();
  assert.deepEqual(logs, []);
  assert.deepEqual(shown, [['Linewise: Need approval', 'Review Approval']]);
  chat.dispose();
});

test('auto delivery logs a failed helper and falls back to the workbench toast', async (context) => {
  const shown: string[][] = [];
  context.mock.method(window, 'showInformationMessage', async (text: string, action: string) => {
    shown.push([text, action]);
    return undefined;
  });
  const { chat, state, output } = create(async () => 'failed');
  const logs: string[] = [];
  context.mock.method(output, 'appendLine', (text: string) => logs.push(text));
  state.question = { id: 'question' };
  chat.publish();
  await tick();
  assert.deepEqual(logs, ['OMP notification could not be displayed.']);
  assert.deepEqual(shown, [['Linewise: Has questions', 'Answer Questions']]);
  chat.dispose();
});

test('a failed system delivery logs once and falls back to the workbench toast', async (context) => {
  fixture.configuration.set('omp.notifications.delivery', 'system');
  const shown: string[][] = [];
  context.mock.method(window, 'showInformationMessage', async (text: string, action: string) => {
    shown.push([text, action]);
    return undefined;
  });
  const { chat, state, output } = create(async () => 'failed');
  const logs: string[] = [];
  context.mock.method(output, 'appendLine', (text: string) => logs.push(text));
  state.question = { id: 'question' };
  chat.publish();
  await tick();
  assert.deepEqual(logs, ['OMP notification could not be displayed.']);
  assert.deepEqual(shown, [['Linewise: Has questions', 'Answer Questions']]);
  chat.dispose();
});

test('workbench delivery never invokes the system notifier', async (context) => {
  fixture.configuration.set('omp.notifications.delivery', 'workbench');
  context.mock.method(window, 'showInformationMessage', async () => undefined);
  let called = false;
  const { chat, state } = create(async () => {
    called = true;
    return 'delivered';
  });
  state.question = { id: 'question' };
  chat.publish();
  await tick();
  assert.equal(called, false);
  chat.dispose();
});

test('a pending workbench toast is hidden when the window regains focus', async (context) => {
  fixture.configuration.set('omp.notifications.delivery', 'workbench');
  context.mock.method(window, 'showInformationMessage', () => new Promise<string>(() => {}));
  const { chat, state } = create();
  const hideCalls = () =>
    fixture.commandCalls.filter((call) => call.id === 'notifications.hideToasts').length;
  for (const listener of fixture.windowStateListeners) listener({ focused: true });
  assert.equal(hideCalls(), 0);
  state.approval = { id: 'approval' };
  chat.publish();
  await tick();
  for (const listener of fixture.windowStateListeners) listener({ focused: false });
  assert.equal(hideCalls(), 0);
  for (const listener of fixture.windowStateListeners) listener({ focused: true });
  assert.equal(hideCalls(), 1);
  for (const listener of fixture.windowStateListeners) listener({ focused: true });
  assert.equal(hideCalls(), 1);
  chat.dispose();
});

test('native notification actions focus the exact pending request without deciding it or starting a prompt', async (context) => {
  const shown: string[][] = [];
  context.mock.method(window, 'showInformationMessage', async (text: string, action: string) => {
    shown.push([text, action]);
    return action;
  });
  const { chat, state } = create();
  state.approval = { id: 'approval' };
  chat.publish();
  await tick();
  assert.deepEqual(shown, [['Linewise: Need approval', 'Review Approval']]);
  assert.deepEqual(state.approval, { id: 'approval' });
  assert.equal(fixture.commandCalls.filter((call) => call.id === 'omp.chat.focus').length, 1);
  assert.ok(
    fixture.messages.some(
      (message: unknown) => (message as { type: string }).type === 'focusAttention',
    ),
  );
  chat.publish();
  assert.equal(shown.length, 1);
  state.approval = undefined;
  state.question = { id: 'question' };
  chat.publish();
  await tick();
  assert.deepEqual(shown[1], ['Linewise: Has questions', 'Answer Questions']);
  state.question = undefined;
  state.turns = [{ id: 'turn', status: 'running' }];
  state.busy = true;
  chat.publish();
  state.turns[0]!.status = 'completed';
  state.busy = false;
  chat.publish();
  await tick();
  assert.deepEqual(shown[2], ['Linewise: Session finished', 'Open Session']);
  chat.dispose();
});

test('late native toast actions recheck ownership both before and after the focus command', async (context) => {
  let choose!: (value: string) => void;
  context.mock.method(
    window,
    'showInformationMessage',
    () =>
      new Promise<string>((resolve) => {
        choose = resolve;
      }),
  );
  const { chat, state } = create();
  state.approval = { id: 'first' };
  chat.publish();
  state.approval = { id: 'second' };
  choose('Review Approval');
  await tick();
  assert.equal(fixture.commandCalls.length, 0);
  context.mock.method(vscode.commands, 'executeCommand', async () => {
    state.sessionId = 'foreign';
  });
  chat.publish();
  choose('Review Approval');
  await tick();
  assert.equal(
    fixture.messages.some(
      (message: unknown) => (message as { type: string }).type === 'focusAttention',
    ),
    false,
  );
  chat.dispose();
});

test('foreground and disabled notifications remain suppressed; dismissed or failed toasts do not cancel requests', async (context) => {
  const shown: string[] = [];
  context.mock.method(window, 'showInformationMessage', async (text: string) => {
    shown.push(text);
    return undefined;
  });
  const { chat, state, output } = create();
  await chat.localAction({ v: 1, type: 'focus', focused: true });
  state.question = { id: 'foreground' };
  chat.publish();
  assert.deepEqual(shown, []);
  await chat.localAction({ v: 1, type: 'focus', focused: false });
  chat.publish();
  assert.deepEqual(shown, []);
  fixture.configuration.set('omp.notifications.enabled', false);
  state.question = { id: 'disabled' };
  chat.publish();
  assert.deepEqual(shown, []);
  fixture.configuration.set('omp.notifications.enabled', true);
  state.question = { id: 'dismissed' };
  chat.publish();
  await tick();
  assert.deepEqual(state.question, { id: 'dismissed' });
  assert.equal(fixture.commandCalls.length, 0);
  const logs: string[] = [];
  context.mock.method(output, 'appendLine', (text: string) => logs.push(text));
  context.mock.method(window, 'showInformationMessage', async () => {
    throw new Error('private failure details');
  });
  state.question = { id: 'failed' };
  chat.publish();
  await tick();
  assert.deepEqual(logs, ['OMP notification could not be displayed.']);
  assert.deepEqual(state.question, { id: 'failed' });
  chat.dispose();
});
