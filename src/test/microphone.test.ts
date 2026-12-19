import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { linuxRecorderCandidates, startMicrophoneRecorder } from '../microphone.js';
import type { spawn } from 'node:child_process';

interface FakeChild extends EventEmitter {
  pid: number | undefined;
  stdout: PassThrough;
  stderr: PassThrough;
  kill(signal?: NodeJS.Signals): boolean;
  signals: (NodeJS.Signals | undefined)[];
}

function fakeChild(options: { onSpawn: (child: FakeChild) => void }): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.pid = undefined;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.signals = [];
  child.kill = (signal?: NodeJS.Signals) => {
    child.signals.push(signal);
    queueMicrotask(() => child.emit('close', null, signal ?? 'SIGTERM'));
    return true;
  };
  queueMicrotask(() => options.onSpawn(child));
  return child;
}

test('microphone recorder falls back to the next candidate after a spawn error', async () => {
  const audio: Buffer[] = [];
  const commands: string[] = [];
  const children: FakeChild[] = [];
  const spawned = ((command: string) => {
    commands.push(command);
    const child = fakeChild({
      onSpawn: (target) => {
        if (commands.length === 1) target.emit('error', new Error('spawn ENOENT'));
        else target.stdout.write(Buffer.from([1, 0, 2, 0]));
      },
    });
    children.push(child);
    return child;
  }) as unknown as typeof spawn;

  const recorder = await startMicrophoneRecorder(
    (chunk) => audio.push(chunk),
    () => assert.fail('No asynchronous recorder error was expected.'),
    {
      candidates: [
        { command: 'parecord', args: [] },
        { command: 'arecord', args: [] },
      ],
      spawn: spawned,
    },
  );
  assert.deepEqual(commands, ['parecord', 'arecord']);
  assert.equal(audio.length, 1);
  assert.deepEqual([...audio[0]!], [1, 0, 2, 0]);
  await recorder.stop();
  assert.deepEqual(children[1]!.signals, ['SIGINT']);
  await recorder.stop();
  assert.deepEqual(children[1]!.signals, ['SIGINT']);
});

test('microphone recorder reports every failed candidate when no input opens', async () => {
  const spawned = (() =>
    fakeChild({
      onSpawn: (child) => {
        child.stderr.write('Connection failure: Connection refused\n');
        queueMicrotask(() => child.emit('close', 1, null));
      },
    })) as unknown as typeof spawn;
  await assert.rejects(
    startMicrophoneRecorder(
      () => assert.fail('No audio should be produced.'),
      () => assert.fail('No asynchronous error should be produced.'),
      {
        candidates: [
          { command: 'parecord', args: [] },
          { command: 'arecord', args: [] },
        ],
        spawn: spawned,
      },
    ),
    /parecord: parecord exited \(code 1\): Connection failure: Connection refused; arecord: arecord exited \(code 1\): Connection failure: Connection refused/,
  );
});

test('microphone recorder rejects candidates that produce no audio before the probe deadline', async () => {
  const spawned = (() => fakeChild({ onSpawn: () => {} })) as unknown as typeof spawn;
  await assert.rejects(
    startMicrophoneRecorder(
      () => assert.fail('No audio should be produced.'),
      () => assert.fail('No asynchronous error should be produced.'),
      {
        candidates: [{ command: 'silent', args: [] }],
        spawn: spawned,
        probeMs: 10,
      },
    ),
    /silent: no audio data received/,
  );
});

test('microphone recorder cancels its process and reports post-start audio failures', async () => {
  const children: FakeChild[] = [];
  const spawned = (() => {
    const child = fakeChild({ onSpawn: (target) => target.stdout.write(Buffer.from([1, 0])) });
    children.push(child);
    return child;
  }) as unknown as typeof spawn;
  const recorder = await startMicrophoneRecorder(
    () => {},
    () => assert.fail('No asynchronous error expected.'),
    { candidates: [{ command: 'parecord', args: [] }], spawn: spawned },
  );
  await recorder.cancel();
  assert.deepEqual(children[0]!.signals, ['SIGKILL']);

  const errors: Error[] = [];
  let chunks = 0;
  const failing = (() =>
    fakeChild({
      onSpawn: (target) => target.stdout.write(Buffer.from([1, 0])),
    })) as unknown as typeof spawn;
  const active = await startMicrophoneRecorder(
    () => {
      chunks += 1;
      if (chunks > 1) throw new Error('audio consumer failed');
    },
    (error) => errors.push(error),
    { candidates: [{ command: 'parecord', args: [] }], spawn: failing },
  );
  await active.stop();
  assert.equal(chunks, 1);
  assert.deepEqual(errors, []);
});

test('microphone recorder stops when a post-start consumer throws', async () => {
  const errors: Error[] = [];
  const children: FakeChild[] = [];
  let chunks = 0;
  const spawned = (() => {
    const child = fakeChild({ onSpawn: (target) => target.stdout.write(Buffer.from([1, 0])) });
    children.push(child);
    return child;
  }) as unknown as typeof spawn;
  await startMicrophoneRecorder(
    () => {
      chunks += 1;
      if (chunks > 1) throw new Error('audio consumer failed');
    },
    (error) => errors.push(error),
    { candidates: [{ command: 'parecord', args: [] }], spawn: spawned },
  );
  children[0]!.stdout.write(Buffer.from([2, 0]));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(
    errors.map((error) => error.message),
    ['audio consumer failed'],
  );
  assert.ok(children[0]!.signals.includes('SIGKILL'));
});

test('microphone recorder rejects spawn failures, missing pipes and first-chunk errors', async () => {
  await assert.rejects(
    startMicrophoneRecorder(
      () => assert.fail('No audio expected.'),
      () => assert.fail('No asynchronous error expected.'),
      {
        candidates: [{ command: 'broken', args: [] }],
        spawn: (() => {
          throw new Error('spawn failed');
        }) as unknown as typeof spawn,
      },
    ),
    /broken: spawn failed/,
  );

  const noPipes = (() => {
    const child = new EventEmitter() as unknown as FakeChild;
    child.pid = undefined;
    child.stdout = undefined as unknown as PassThrough;
    child.stderr = undefined as unknown as PassThrough;
    child.signals = [];
    child.kill = (signal?: NodeJS.Signals) => {
      child.signals.push(signal);
      return true;
    };
    return child;
  }) as unknown as typeof spawn;
  await assert.rejects(
    startMicrophoneRecorder(
      () => assert.fail('No audio expected.'),
      () => assert.fail('No asynchronous error expected.'),
      { candidates: [{ command: 'nopipes', args: [] }], spawn: noPipes },
    ),
    /recorder did not provide audio pipes/,
  );

  const throwing = (() =>
    fakeChild({
      onSpawn: (target) => target.stdout.write(Buffer.from([1, 0])),
    })) as unknown as typeof spawn;
  await assert.rejects(
    startMicrophoneRecorder(
      () => {
        throw new Error('first chunk failed');
      },
      () => assert.fail('No asynchronous error expected.'),
      { candidates: [{ command: 'first', args: [] }], spawn: throwing },
    ),
    /first chunk failed/,
  );
});

test('microphone recorder reports unexpected exits and asynchronous child errors', async () => {
  const children: FakeChild[] = [];
  const spawned = (() => {
    const child = fakeChild({ onSpawn: (target) => target.stdout.write(Buffer.from([1, 0])) });
    children.push(child);
    return child;
  }) as unknown as typeof spawn;
  const closeErrors: Error[] = [];
  await startMicrophoneRecorder(
    () => {},
    (error) => closeErrors.push(error),
    { candidates: [{ command: 'close', args: [] }], spawn: spawned },
  );
  const first = children[0]!;
  first.stderr.write('bad\u0000\nline');
  first.emit('close', 2, null);
  assert.deepEqual(
    closeErrors.map((error) => error.message),
    ['Microphone recorder stopped unexpectedly (code 2): bad line'],
  );

  const errorErrors: Error[] = [];
  const second = await startMicrophoneRecorder(
    () => {},
    (error) => errorErrors.push(error),
    { candidates: [{ command: 'error', args: [] }], spawn: spawned },
  );
  children[1]!.emit('error', new Error('device lost'));
  assert.deepEqual(
    errorErrors.map((error) => error.message),
    ['device lost'],
  );
  await second.cancel();
});

test('linux recorder candidates prefer PulseAudio, then ALSA and ffmpeg', () => {
  const candidates = linuxRecorderCandidates();
  assert.deepEqual(
    candidates.map((candidate) => candidate.command),
    ['parecord', 'arecord', 'ffmpeg', 'ffmpeg'],
  );
  assert.ok(candidates[0]!.args.includes('--device=@DEFAULT_SOURCE@'));
});
