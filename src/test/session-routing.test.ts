import assert from 'node:assert/strict';
import test from 'node:test';
import type { ContentBlock } from '@agentclientprotocol/sdk';
import { setup } from './extension-setup.js';
import { transport } from './acp-fixture.js';

function promptText(blocks: ContentBlock[]): string {
  return blocks[0]?.type === 'text' ? blocks[0].text : '';
}

async function twoSessions(context: Parameters<typeof setup>[0]) {
  const host = await setup(context);
  transport.nextSessionId = 'one';
  await host.request({ type: 'connect' });
  transport.nextSessionId = 'two';
  await host.request({ type: 'new' });
  const one = transport.clients.find((client) => client.sessionId === 'one')!;
  const two = transport.clients.find((client) => client.sessionId === 'two')!;
  assert.ok(one);
  assert.ok(two);
  return { host, one, two };
}

function turns(host: Awaited<ReturnType<typeof setup>>, id: string) {
  return host.storedState!().sessions.find((session) => session.id === id)!.turns;
}

test('a targeted prompt runs in the named session and keeps the visible focus', async (context) => {
  const { host, one, two } = await twoSessions(context);
  const sent: string[] = [];
  one.onPrompt = async (blocks) => {
    sent.push(`one:${promptText(blocks)}`);
  };
  two.onPrompt = async (blocks) => {
    sent.push(`two:${promptText(blocks)}`);
  };

  await host.request({ type: 'resumeSession', id: 'one' });
  await host.request({ type: 'prompt', sessionId: 'two', text: 'targeted' });

  assert.deepEqual(sent, ['two:targeted']);
  assert.equal(host.status()!.sessionId, 'one');
  assert.equal(host.storedState!().activeSessionId, 'one');
  assert.equal(turns(host, 'two')[0]!.prompt, 'targeted');
  assert.equal(turns(host, 'one').length, 0);
});

test('a prompt with an unknown or disconnected target is refused before side effects', async (context) => {
  const { host, two } = await twoSessions(context);
  const sent: string[] = [];
  two.onPrompt = async (blocks) => {
    sent.push(promptText(blocks));
  };
  await host.request({ type: 'resumeSession', id: 'one' });

  await assert.rejects(
    host.request({ type: 'prompt', sessionId: 'ghost', text: 'misrouted' }),
    /not connected/,
  );
  assert.deepEqual(sent, []);
  assert.equal(turns(host, 'one').length, 0);
  assert.equal(turns(host, 'two').length, 0);
  assert.equal(host.status()!.sessionId, 'one');
});

test('Stop cancels the named running session and never a stale or focused sibling', async (context) => {
  const { host, one, two } = await twoSessions(context);
  let releaseOne!: () => void;
  let releaseTwo!: () => void;
  let enteredOne!: () => void;
  let enteredTwo!: () => void;
  const startedOne = new Promise<void>((resolve) => {
    enteredOne = resolve;
  });
  const startedTwo = new Promise<void>((resolve) => {
    enteredTwo = resolve;
  });
  one.onPrompt = () =>
    new Promise<void>((resolve) => {
      releaseOne = resolve;
      enteredOne();
    });
  two.onPrompt = () =>
    new Promise<void>((resolve) => {
      releaseTwo = resolve;
      enteredTwo();
    });
  one.onCancel = () => releaseOne();
  two.onCancel = () => releaseTwo();

  await host.request({ type: 'resumeSession', id: 'two' });
  const background = host.request({ type: 'prompt', sessionId: 'one', text: 'background' });
  await startedOne;

  await host.request({ type: 'cancel', sessionId: 'ghost' });
  assert.equal(
    host.storedState!().sessions.find((session) => session.id === 'one')!.turns[0]!.status,
    'running',
  );
  await host.request({ type: 'cancel', sessionId: 'one' });
  await background;
  assert.equal(turns(host, 'one')[0]!.status, 'cancelled');
  assert.equal(host.status()!.sessionId, 'two');

  const foreground = host.request({ type: 'prompt', text: 'foreground' });
  await startedTwo;
  await host.request({ type: 'cancel', sessionId: 'ghost' });
  assert.equal(turns(host, 'two')[0]!.status, 'running');
  await host.request({ type: 'cancel', sessionId: 'two' });
  await foreground;
  assert.equal(turns(host, 'two')[0]!.status, 'cancelled');
});

test('follow-up queue requests resolve against their owning session', async (context) => {
  const { host, one } = await twoSessions(context);
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  one.onPrompt = () =>
    new Promise<void>((resolve) => {
      release = resolve;
      entered();
    });
  one.onCancel = () => release();

  await host.request({ type: 'resumeSession', id: 'one' });
  const running = host.request({ type: 'prompt', text: 'first' });
  await started;
  await host.request({ type: 'resumeSession', id: 'two' });

  await host.request({ type: 'queuePrompt', sessionId: 'one', text: 'for one' });
  assert.deepEqual(host.status()!.queued, []);
  await assert.rejects(
    host.request({ type: 'queuePrompt', sessionId: 'two', text: 'wrong session' }),
    /running prompt/,
  );
  await assert.rejects(
    host.request({ type: 'queuePrompt', sessionId: 'ghost', text: 'stale' }),
    /not connected/,
  );

  await host.request({ type: 'resumeSession', id: 'one' });
  assert.equal(host.status()!.queued[0]!.text, 'for one');
  await host.request({ type: 'removeQueued', sessionId: 'one', id: host.status()!.queued[0]!.id });
  assert.deepEqual(host.status()!.queued, []);
  await host.request({ type: 'cancel', sessionId: 'one' });
  await running;
});

test('a late connect completion does not steal focus or rewrite the active session', async (context) => {
  const host = await setup(context);
  transport.nextSessionId = 'one';
  await host.request({ type: 'connect' });

  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  transport.onStart = () =>
    new Promise<void>((resolve) => {
      release = resolve;
      entered();
    });
  transport.nextSessionId = 'two';
  const connecting = host.request({ type: 'new' });
  await started;

  await host.request({ type: 'openSession', id: 'one' });
  assert.equal(host.status()!.sessionId, 'one');

  release();
  await connecting;

  assert.equal(host.status()!.sessionId, 'one');
  assert.equal(host.storedState!().activeSessionId, 'one');
  const late = host.storedState!().sessions.find((session) => session.id === 'two');
  assert.ok(late);
  assert.equal(late.turns.length, 0);
  assert.equal(host.status()!.sessions.find((session) => session.id === 'two')!.connected, true);

  const sent: string[] = [];
  transport.clients.find((client) => client.sessionId === 'two')!.onPrompt = async (blocks) => {
    sent.push(promptText(blocks));
  };
  await host.request({ type: 'prompt', sessionId: 'two', text: 'late target' });
  assert.deepEqual(sent, ['late target']);
  assert.equal(turns(host, 'two')[0]!.prompt, 'late target');
  assert.equal(turns(host, 'one').length, 0);
  assert.equal(host.status()!.sessionId, 'one');
});

test('a disconnected non-focused controller refuses a prompt instead of reconnecting', async (context) => {
  const { host, two } = await twoSessions(context);
  await host.request({ type: 'disconnect' });
  await host.request({ type: 'resumeSession', id: 'one' });
  transport.configError = new Error('connect refused');
  await assert.rejects(host.request({ type: 'resumeSession', id: 'two' }), /connect refused/);
  transport.configError = undefined;
  await host.request({ type: 'resumeSession', id: 'one' });
  await assert.rejects(
    host.request({ type: 'prompt', sessionId: 'two', text: 'stale controller' }),
    /not connected/,
  );
  assert.equal(two.connected, false);
  assert.equal(turns(host, 'two').length, 0);
});

test('a prompt for the active saved session without a controller connects that identity', async (context) => {
  const { host, two } = await twoSessions(context);
  await host.request({ type: 'disconnect' });
  await host.request({ type: 'resumeSession', id: 'one' });
  transport.nextSessionId = 'three';
  await host.request({ type: 'new' });
  assert.notEqual(host.status()!.sessionId, 'two');
  await host.request({ type: 'openSession', id: 'two' });
  transport.nextSessionId = 'two';
  await host.request({ type: 'prompt', sessionId: 'two', text: 'resume saved' });
  assert.equal(turns(host, 'two')[0]!.prompt, 'resume saved');
  const resumed = transport.clients.filter((client) => client.sessionId === 'two').at(-1)!;
  assert.notEqual(resumed, two);
  assert.equal(resumed.connected, true);
  assert.equal(host.status()!.sessionId, 'two');
});
