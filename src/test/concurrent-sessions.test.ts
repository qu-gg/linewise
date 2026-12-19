import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { setup } from './extension-setup.js';
import { fixture } from './vscode-fixture.js';
import { transport } from './acp-fixture.js';

async function waitFor(predicate: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, 'condition did not become true');
    await tick();
  }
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

test('text document changes refresh the focused presentation', async (context) => {
  const host = await setup(context);
  await host.request({ type: 'connect' });
  fixture.listeners[0]!();
  await tick();
  await tick();
  assert.equal(host.status()!.connected, true);
});

test('failed retry reports the retained focused turn', async (context) => {
  const host = await setup(context);
  await host.request({ type: 'connect' });
  await host.request({ type: 'prompt', text: 'retry me' });
  const turn = host.status()!.turns.at(-1)!;
  await assert.rejects(host.request({ type: 'retryTurn', id: turn.id }), /history|verified/);
  assert.ok(
    fixture.messages.some((message) => {
      const update = message as { type?: string; ok?: boolean };
      return update.type === 'editResult' && update.ok === false;
    }),
  );
});

test('host commands route New Session, Stop and browser controls through the focused controller', async (context) => {
  await setup(context);
  transport.nextSessionId = 'one';
  await fixture.commands.get('omp.newSession')!();
  assert.equal(transport.client!.connected, true);
  await fixture.commands.get('omp.stop')!();
  assert.equal(transport.client!.connected, true);
  await fixture.commands.get('omp.closeBrowser')!();
  await fixture.commands.get('omp.sessions')!();
});

test('multiple sessions have distinct identities and control roots without a live cap', async (context) => {
  const { host, one, two } = await twoSessions(context);
  transport.nextSessionId = 'three';
  await host.request({ type: 'new' });
  const three = transport.clients.find((client) => client.sessionId === 'three')!;
  assert.ok(three);
  assert.equal(host.status()!.sessionId, 'three');
  assert.equal(host.storedState!().sessions.length, 3);
  assert.equal(transport.clients.length, 3);
  assert.equal(one.connected, true);
  assert.equal(two.connected, true);
  assert.equal(three.connected, true);
  assert.equal(new Set(transport.clients.map((client) => client.started!.artifacts)).size, 3);
  assert.equal(one.started!.sessionDirectory, two.started!.sessionDirectory);
  assert.equal(two.started!.sessionDirectory, three.started!.sessionDirectory);

  const spawned = transport.clients.length;
  await host.request({ type: 'resumeSession', id: 'one' });
  assert.equal(host.status()!.sessionId, 'one');
  assert.equal(host.status()!.connected, true);
  assert.equal(transport.clients.length, spawned);
  assert.equal(two.connected, true);
  assert.equal(three.connected, true);
  assert.equal(host.storedState!().sessions.length, 3);
});

test('resuming a saved session while another is live adds it without replacing either', async (context) => {
  const host = await setup(context);
  transport.nextSessionId = 'one';
  await host.request({ type: 'connect' });
  await host.request({ type: 'disconnect' });
  transport.nextSessionId = 'two';
  await host.request({ type: 'new' });
  const live = transport.clients.find((client) => client.sessionId === 'two')!;
  assert.equal(live.connected, true);
  const spawned = transport.clients.length;
  transport.nextSessionId = 'one';
  await host.request({ type: 'resumeSession', id: 'one' });
  const resumed = transport.clients.filter((client) => client.sessionId === 'one').at(-1)!;
  assert.equal(host.status()!.sessionId, 'one');
  assert.equal(resumed.connected, true);
  assert.equal(live.connected, true);
  assert.equal(transport.clients.length, spawned + 1);
  assert.equal(host.storedState!().sessions.length, 2);
});

test('a failed New Session removes only the new controller and restores focus', async (context) => {
  const host = await setup(context);
  transport.nextSessionId = 'one';
  await host.request({ type: 'connect' });
  transport.configError = new Error('second start failed');
  await assert.rejects(host.request({ type: 'new' }), /second start failed/);
  assert.equal(host.status()!.sessionId, 'one');
  assert.equal(host.status()!.connected, true);
  assert.equal(host.storedState!().sessions.length, 1);
});

test('concurrent prompts and focus keep turns, Stop and session status isolated', async (context) => {
  const { host, one, two } = await twoSessions(context);
  let releaseOne!: () => void;
  let releaseTwo!: () => void;
  one.onPrompt = () =>
    new Promise<void>((resolve) => {
      releaseOne = resolve;
    });
  two.onPrompt = () =>
    new Promise<void>((resolve) => {
      releaseTwo = resolve;
    });
  one.onCancel = () => releaseOne();
  two.onCancel = () => releaseTwo();

  await host.request({ type: 'resumeSession', id: 'one' });
  const first = host.request({ type: 'prompt', text: 'first prompt' });
  await waitFor(() => Boolean(releaseOne));
  await host.request({ type: 'resumeSession', id: 'two' });
  const second = host.request({ type: 'prompt', text: 'second prompt' });
  await waitFor(() => Boolean(releaseTwo));

  const status = host.status()!;
  assert.equal(status.sessionId, 'two');
  const sessions = status.sessions as { id: string; busy: boolean; running: boolean }[];
  assert.equal(sessions.find((session) => session.id === 'one')!.busy, true);
  assert.equal(sessions.find((session) => session.id === 'one')!.running, true);
  assert.equal(sessions.find((session) => session.id === 'two')!.busy, true);

  await host.request({ type: 'cancel' });
  await second;
  assert.equal(one.connected, true);
  assert.equal(two.connected, true);
  assert.equal(host.status()!.busy, false);
  assert.equal(
    (host.status()!.sessions as { id: string; busy: boolean }[]).find(
      (session) => session.id === 'one',
    )!.busy,
    true,
  );

  releaseOne();
  await first;
  await host.request({ type: 'resumeSession', id: 'one' });
  assert.equal(host.status()!.turns[0]!.status, 'completed');
  assert.equal(host.status()!.turns[0]!.prompt, 'first prompt');
  assert.equal(host.status()!.connected, true);
  assert.equal(two.connected, true);
});

test('background stream chunks do not republish the focused empty session', async (context) => {
  const { host, one } = await twoSessions(context);
  let release!: () => void;
  one.onPrompt = () => new Promise<void>((resolve) => (release = resolve));
  one.onCancel = () => release();
  await host.request({ type: 'resumeSession', id: 'one' });
  const running = host.request({ type: 'prompt', text: 'background stream' });
  await waitFor(() => Boolean(release));
  await host.request({ type: 'resumeSession', id: 'two' });
  await new Promise((resolve) => setTimeout(resolve, 80));
  fixture.messages.length = 0;
  await one.handlers.update({
    sessionId: 'one',
    update: {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'more background text' },
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.deepEqual(
    fixture.messages.filter((message) => {
      const type = (message as { type?: string }).type;
      return type === 'state' || type === 'statePatch';
    }),
    [],
  );
  const background = host.storedState!().sessions.find((session) => session.id === 'one')!;
  assert.match(background.turns.at(-1)!.blocks.at(-1)!.text ?? '', /more background text/);
  release();
  await running;
});

test('permission mode and pending approvals are owned by the focused session', async (context) => {
  const { host, one, two } = await twoSessions(context);
  await host.request({ type: 'permissions', mode: 'yolo', confirmed: true });
  assert.equal(host.status()!.permissions, 'yolo');
  await host.request({ type: 'resumeSession', id: 'one' });
  assert.equal(host.status()!.permissions, 'rules');
  await host.request({ type: 'permissions', mode: 'ask' });
  assert.equal(host.status()!.permissions, 'ask');

  one.onPrompt = async () => {
    const handle = await one.handlers.terminals!.create({
      sessionId: 'one',
      command: process.execPath,
      args: ['-e', 'process.stdout.write("approved");'],
      env: [{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }],
    });
    await one.handlers.terminals!.waitForExit({ sessionId: 'one', ...handle });
    await one.handlers.terminals!.release({ sessionId: 'one', ...handle });
  };
  const running = host.request({ type: 'prompt', text: 'needs approval' });
  await waitFor(() => Boolean(host.status()!.approval));
  const card = host.status()!.approval!;
  assert.equal(card.kind, 'command');

  await host.request({ type: 'resumeSession', id: 'two' });
  assert.equal(host.status()!.sessionId, 'two');
  assert.equal(host.status()!.approval, undefined);
  assert.equal(host.status()!.permissions, 'yolo');

  await host.request({ type: 'approval', id: card.id, decision: 'allow' });
  await host.request({ type: 'resumeSession', id: 'one' });
  assert.equal(host.status()!.approval!.id, card.id);
  await host.request({ type: 'approval', id: card.id, decision: 'allow' });
  await running;
  assert.equal(host.status()!.connected, true);
  assert.equal(host.status()!.turns[0]!.status, 'completed');
  assert.equal(two.connected, true);
});

test('concurrent writes enter distinct session review while cross-session tools refuse', async (context) => {
  const { host, one, two } = await twoSessions(context);
  const firstPath = `${host.root}/one.txt`;
  const secondPath = `${host.root}/two.txt`;
  one.onPrompt = async () => {
    await one.handlers.write({ sessionId: 'one', path: firstPath, content: 'one\n' });
  };
  two.onPrompt = async () => {
    await two.handlers.write({ sessionId: 'two', path: secondPath, content: 'two\n' });
    await assert.rejects(
      two.handlers.terminals!.create({ sessionId: 'one', command: '/bin/true' }),
      /active prompt|another session|No active/,
    );
  };
  await host.request({ type: 'resumeSession', id: 'one' });
  const first = host.request({ type: 'prompt', text: 'write one' });
  await first;
  await host.request({ type: 'resumeSession', id: 'two' });
  const second = host.request({ type: 'prompt', text: 'write two' });
  await second;

  const changes = host.storedState!().changes;
  assert.deepEqual(changes.map((change) => change.sessionId).sort(), ['one', 'two']);
  assert.deepEqual(
    host
      .status()!
      .changes.map((change) => change.name)
      .sort(),
    ['two.txt'],
  );
  await host.request({ type: 'resumeSession', id: 'one' });
  assert.deepEqual(
    host.status()!.changes.map((change) => change.name),
    ['one.txt'],
  );
});

test('same-path edits from the second live session keep the owning-session refusal', async (context) => {
  const { host, one, two } = await twoSessions(context);
  const target = `${host.root}/shared.txt`;
  one.onPrompt = async () => {
    await one.handlers.write({ sessionId: 'one', path: target, content: 'one\n' });
  };
  two.onPrompt = async () => {
    await two.handlers.write({ sessionId: 'two', path: target, content: 'two\n' });
  };
  await host.request({ type: 'resumeSession', id: 'one' });
  await host.request({ type: 'prompt', text: 'write first' });
  await host.request({ type: 'resumeSession', id: 'two' });
  await assert.rejects(
    host.request({ type: 'prompt', text: 'write second' }),
    /owning session|newer changes|pending review/,
  );
  assert.equal(host.storedState!().changes.length, 1);
  assert.equal(host.storedState!().changes[0]!.sessionId, 'one');
});

test('focusing a saved non-live session leaves live sessions connected', async (context) => {
  const { host, one, two } = await twoSessions(context);
  const saved = host.storedState!().sessions.find((session) => session.id === 'one')!;
  await host.request({ type: 'resumeSession', id: saved.id });
  await host.request({ type: 'disconnect' });
  assert.equal(one.connected, false);
  assert.equal(two.connected, true);
  assert.equal(host.status()!.connected, true);
  assert.equal(host.status()!.sessionId, 'two');
  await host.request({ type: 'openSession', id: saved.id });
  assert.equal(host.status()!.sessionId, saved.id);
  assert.equal(host.status()!.connected, false);
  assert.equal(two.connected, true);
});

test('opening a live sibling during a prompt preserves pending approval and focus targets', async (context) => {
  const { host, one, two } = await twoSessions(context);
  one.onPrompt = async () => {
    const handle = await one.handlers.terminals!.create({
      sessionId: 'one',
      command: process.execPath,
      args: ['-e', 'process.stdout.write("approved");'],
      env: [{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }],
    });
    await one.handlers.terminals!.waitForExit({ sessionId: 'one', ...handle });
    await one.handlers.terminals!.release({ sessionId: 'one', ...handle });
  };
  await host.request({ type: 'resumeSession', id: 'one' });
  const running = host.request({ type: 'prompt', text: 'needs approval' });
  await waitFor(() => Boolean(host.status()!.approval));
  const card = host.status()!.approval!;

  await host.request({ type: 'sessions' });
  assert.equal(host.status()!.sessionId, 'one');
  assert.equal(host.status()!.approval!.id, card.id);

  await host.request({ type: 'openSession', id: 'two' });
  assert.equal(host.status()!.sessionId, 'two');
  assert.equal(host.status()!.approval, undefined);
  const background = host.status()!.sessions.find((session) => session.id === 'one')! as {
    running: boolean;
    available: boolean;
  };
  assert.equal(background.running, true);
  assert.equal(background.available, false);
  assert.equal(two.connected, true);

  await host.request({ type: 'openSession', id: 'one' });
  assert.equal(host.status()!.approval!.id, card.id);
  await host.request({ type: 'approval', id: card.id, decision: 'allow' });
  await running;
  assert.equal(host.status()!.turns.at(-1)!.status, 'completed');
});

test('idle sessions rename and archive while a sibling runs, but a running target refuses', async (context) => {
  const { host, one } = await twoSessions(context);
  let release!: () => void;
  one.onPrompt = () =>
    new Promise<void>((resolve) => {
      release = resolve;
    });
  one.onCancel = () => release();
  await host.request({ type: 'resumeSession', id: 'one' });
  const running = host.request({ type: 'prompt', text: 'stall' });
  await waitFor(() => Boolean(release));
  assert.equal(host.status()!.busy, true);

  await host.request({ type: 'renameSession', id: 'two', title: 'Idle title' });
  assert.equal(
    host.status()!.sessions.find((session) => session.id === 'two')!.title,
    'Idle title',
  );
  await assert.rejects(
    host.request({ type: 'renameSession', id: 'one', title: 'Busy' }),
    /This session is running; Stop or wait before renaming it\./,
  );
  await assert.rejects(
    host.request({ type: 'archiveSession', id: 'one' }),
    /This session is running; Stop or wait before archiving it\./,
  );
  await assert.rejects(
    host.request({ type: 'restoreSession', id: 'one' }),
    /Wait for this session operation to finish first\./,
  );
  assert.equal(host.status()!.sessionId, 'one');
  assert.equal(one.connected, true);

  await host.request({ type: 'cancel' });
  await running;
  await host.request({ type: 'archiveSession', id: 'two' });
  assert.equal(host.status()!.sessions.find((session) => session.id === 'two')!.archived, true);
  assert.equal(one.connected, true);
});
