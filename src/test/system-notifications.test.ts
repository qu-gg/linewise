import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deliverSystemNotification,
  notificationCommand,
  runNotification,
  systemPayload,
  type NotificationProcess,
  type NotificationSpawn,
} from '../system-notifications.js';

function fakeChild() {
  const handlers = new Map<string, (value: unknown) => void>();
  let killed = false;
  const child = {
    once(event: string, listener: (value: unknown) => void) {
      handlers.set(event, listener);
      return child;
    },
    kill() {
      killed = true;
      return true;
    },
  };
  return {
    process: child as unknown as NotificationProcess,
    emit(event: string, value?: unknown) {
      handlers.get(event)?.(value);
    },
    killed: () => killed,
  };
}

const approval = systemPayload('approval');

test('system payloads are exactly the fixed generic strings', () => {
  assert.deepEqual(systemPayload('approval'), { title: 'Linewise', body: 'Need approval' });
  assert.deepEqual(systemPayload('questions'), { title: 'Linewise', body: 'Has questions' });
  assert.deepEqual(systemPayload('finished'), { title: 'Linewise', body: 'Session finished' });
});

test('linux uses notify-send with a fixed argument array', () => {
  assert.deepEqual(notificationCommand('linux', approval), {
    command: 'notify-send',
    args: [
      '--app-name=Linewise',
      '--urgency=normal',
      '--expire-time=8000',
      '--',
      'Linewise',
      'Need approval',
    ],
  });
});

test('sound option adds the fixed freedesktop sound hint', () => {
  assert.deepEqual(notificationCommand('linux', approval, { sound: true }), {
    command: 'notify-send',
    args: [
      '--app-name=Linewise',
      '--urgency=normal',
      '--expire-time=8000',
      '--hint=string:sound-name:message-new-instant',
      '--',
      'Linewise',
      'Need approval',
    ],
  });
  assert.deepEqual(notificationCommand('linux', approval, { sound: false }), {
    command: 'notify-send',
    args: [
      '--app-name=Linewise',
      '--urgency=normal',
      '--expire-time=8000',
      '--',
      'Linewise',
      'Need approval',
    ],
  });
});

test('macOS, Windows and unknown platforms decline system delivery', async () => {
  for (const platform of ['darwin', 'win32', 'freebsd']) {
    assert.equal(notificationCommand(platform, approval), undefined);
    let spawned = false;
    const spawn: NotificationSpawn = () => {
      spawned = true;
      return fakeChild().process;
    };
    assert.equal(await deliverSystemNotification(spawn, platform, approval), 'unsupported');
    assert.equal(spawned, false);
  }
});

test('delivery spawns once on Linux and reports the helper result', async () => {
  let spawned = 0;
  const child = fakeChild();
  const spawn: NotificationSpawn = () => {
    spawned++;
    return child.process;
  };
  const delivered = deliverSystemNotification(spawn, 'linux', approval);
  child.emit('close', 0);
  assert.equal(await delivered, 'delivered');
  assert.equal(spawned, 1);
  assert.equal(child.killed(), false);
});

test('a failed Linux helper reports failed delivery', async () => {
  const child = fakeChild();
  const delivered = deliverSystemNotification(() => child.process, 'linux', approval);
  child.emit('close', 2);
  assert.equal(await delivered, 'failed');
});

test('a non-zero helper exit is a failed delivery and kills the helper', async () => {
  const child = fakeChild();
  const delivered = runNotification(() => child.process, 'notify-send', [], 100);
  child.emit('close', 2);
  assert.equal(await delivered, false);
  assert.equal(child.killed(), true);
});

test('a spawn error is a failed delivery', async () => {
  const child = fakeChild();
  const delivered = runNotification(() => child.process, 'notify-send', [], 100);
  child.emit('error', new Error('missing'));
  assert.equal(await delivered, false);
});

test('a hung helper times out without holding the caller', async () => {
  const child = fakeChild();
  const delivered = await runNotification(() => child.process, 'notify-send', [], 5);
  assert.equal(delivered, false);
  assert.equal(child.killed(), true);
});

test('a synchronous spawn failure is a failed delivery', async () => {
  const spawn: NotificationSpawn = () => {
    throw new Error('ENOENT');
  };
  assert.equal(await runNotification(spawn, 'notify-send', [], 100), false);
});
