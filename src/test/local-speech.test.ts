import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, open, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { LocalSpeech } from '../local-speech.js';
import { SPEECH_MODEL, speechModelDirectory } from '../speech-model.js';
import type {
  SpeechBackend,
  SpeechEngine,
  SpeechEngineHandlers,
  SpeechRecorder,
} from '../speech-contract.js';

async function createSparseModel(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  for (const file of SPEECH_MODEL.files) {
    const handle = await open(path.join(directory, file.name), 'w', 0o600);
    try {
      await handle.truncate(file.bytes);
    } finally {
      await handle.close();
    }
  }
}

class FakeEngine implements SpeechEngine {
  accepted: Float32Array[] = [];
  partialText = '';
  finished = false;
  disposed = false;
  prepared = 0;
  resetCalls = 0;

  constructor(
    readonly handlers: SpeechEngineHandlers,
    readonly finalText: string,
  ) {}

  async prepare(_directory: string): Promise<void> {
    this.prepared += 1;
  }

  accept(samples: Float32Array): void {
    this.accepted.push(samples);
  }

  partial(): string {
    return this.partialText;
  }

  async finish(): Promise<string> {
    this.finished = true;
    return this.finalText;
  }

  reset(): void {
    this.resetCalls += 1;
  }

  dispose(): void {
    this.disposed = true;
  }
}

class FakeRecorder implements SpeechRecorder {
  stopped = 0;
  cancelled = 0;

  constructor(private readonly stopError?: Error) {}

  async stop(): Promise<void> {
    this.stopped += 1;
    if (this.stopError) throw this.stopError;
  }

  async cancel(): Promise<void> {
    this.cancelled += 1;
  }
}

class FakeBackend implements SpeechBackend {
  engine: FakeEngine | undefined;
  engineDirectory = '';
  engineCalls = 0;
  recorder = new FakeRecorder();
  recorderCalls = 0;
  audio: ((chunk: Buffer) => void) | undefined;
  recorderError: ((error: Error) => void) | undefined;
  downloads: string[] = [];
  progress: [number, number][] = [];
  stopError: Error | undefined;

  constructor(private readonly finalText = 'hello world') {}

  async createEngine(directory: string, handlers: SpeechEngineHandlers): Promise<SpeechEngine> {
    this.engineCalls += 1;
    this.engineDirectory = directory;
    this.engine = new FakeEngine(handlers, this.finalText);
    return this.engine;
  }
  async startRecorder(
    onAudio: (chunk: Buffer) => void,
    onError: (error: Error) => void,
  ): Promise<SpeechRecorder> {
    this.recorderCalls += 1;
    this.audio = onAudio;
    this.recorderError = onError;
    this.recorder = new FakeRecorder(this.stopError);
    return this.recorder;
  }

  async downloadModel(
    directory: string,
    onProgress: (downloaded: number, total: number) => void,
    signal: AbortSignal,
  ): Promise<void> {
    this.downloads.push(directory);
    if (signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    await createSparseModel(directory);
    const total = SPEECH_MODEL.bytes;
    onProgress(Math.floor(total / 2), total);
    onProgress(total, total);
    this.progress.push([total, total]);
  }
}

interface HarnessOptions {
  confirm?: boolean;
  configured?: string;
  remote?: boolean;
  platform?: NodeJS.Platform;
  finalText?: string;
  stopError?: Error;
}

async function createHarness(
  context: { after(callback: () => Promise<void> | void): void },
  options: HarnessOptions = {},
) {
  const storage = await mkdtemp(path.join(os.tmpdir(), 'omp-local-speech-'));
  context.after(() => rm(storage, { recursive: true, force: true }));
  const backend = new FakeBackend(options.finalText);
  backend.stopError = options.stopError;
  let owner = 'session-a';
  let configured = options.configured ?? '';
  let confirmCalls = 0;
  const delivered: { owner: string; text: string }[] = [];
  const errors: Error[] = [];
  const snapshots: { state: string; text: string }[] = [];
  const progress: [number, number][] = [];
  const speech = new LocalSpeech({
    backend,
    storageRoot: storage,
    configuredModel: () => configured,
    owner: () => owner,
    publish: () => snapshots.push(speech.snapshot()),
    deliver: (target, text) => delivered.push({ owner: target, text }),
    onError: (error) => errors.push(error),
    confirmDownload: async () => {
      confirmCalls += 1;
      return options.confirm ?? false;
    },
    runWithProgress: async (_title, task, signal) =>
      task((downloaded, total) => {
        progress.push([downloaded, total]);
      }, signal ?? new AbortController().signal),
    platform: () => options.platform ?? 'linux',
    remote: () => options.remote ?? false,
  });
  return {
    storage,
    backend,
    speech,
    delivered,
    errors,
    snapshots,
    progress,
    confirmCalls: () => confirmCalls,
    setOwner: (value: string) => {
      owner = value;
    },
    setConfigured: (value: string) => {
      configured = value;
    },
  };
}

test('configured model starts a recording, streams audio, and delivers cleaned text', async (context) => {
  const storage = await mkdtemp(path.join(os.tmpdir(), 'omp-local-speech-config-'));
  context.after(() => rm(storage, { recursive: true, force: true }));
  const model = path.join(storage, 'model');
  await createSparseModel(model);
  const harness = await createHarness(context, {
    configured: model,
    finalText: '  hello\n world  ',
  });
  await harness.speech.toggle();
  assert.equal(harness.speech.snapshot().state, 'recording');
  assert.equal(harness.backend.engineDirectory, model);
  assert.equal(harness.backend.recorderCalls, 1);
  assert.equal(harness.confirmCalls(), 0);
  const pcm = Buffer.alloc(4);
  pcm.writeInt16LE(32_767, 0);
  pcm.writeInt16LE(-32_768, 2);
  harness.backend.audio!(pcm);
  assert.equal(harness.backend.engine!.accepted.length, 1);
  assert.ok(Math.abs(harness.backend.engine!.accepted[0]![0]! - 32_767 / 32_768) < 1e-6);
  harness.backend.engine!.partialText = 'hello';
  harness.backend.engine!.handlers.partial('hello');
  assert.equal(harness.speech.snapshot().text, 'hello');
  await harness.speech.toggle();
  assert.equal(harness.speech.snapshot().state, 'idle');
  assert.equal(harness.speech.snapshot().text, '');
  assert.equal(harness.backend.recorder.stopped, 1);
  assert.equal(harness.backend.engine!.finished, true);
  assert.equal(harness.backend.engine!.disposed, false);
  assert.deepEqual(harness.delivered, [{ owner: 'session-a', text: 'hello world' }]);
  assert.deepEqual(harness.errors, []);
});

test('declining the model prompt leaves dictation idle and never downloads', async (context) => {
  const harness = await createHarness(context, { confirm: false });
  await harness.speech.toggle();
  assert.equal(harness.confirmCalls(), 1);
  assert.equal(harness.backend.downloads.length, 0);
  assert.equal(harness.backend.recorderCalls, 0);
  assert.equal(harness.speech.snapshot().state, 'idle');
  assert.deepEqual(harness.errors, []);
});

test('confirmed model download installs into private storage before recording', async (context) => {
  const harness = await createHarness(context, { confirm: true });
  await harness.speech.toggle();
  const expected = speechModelDirectory(harness.storage);
  assert.deepEqual(harness.backend.downloads, [expected]);
  assert.equal(harness.backend.engineDirectory, expected);
  assert.equal(harness.speech.snapshot().state, 'recording');
  assert.ok(harness.snapshots.some((entry) => entry.state === 'downloading'));
  assert.ok(harness.progress.length >= 2);
  assert.ok(harness.progress.some(([downloaded, total]) => downloaded === total));
  await harness.speech.cancel();
  assert.equal(harness.speech.snapshot().state, 'idle');
  assert.equal(harness.backend.recorder.cancelled, 1);
  assert.equal(harness.backend.engine!.disposed, false);
  assert.equal(harness.backend.engine!.resetCalls, 1);
});

test('missing or relative configured model paths fail without downloading', async (context) => {
  const missing = await createHarness(context, {
    configured: '/definitely/missing/linewise-speech-model',
  });
  await assert.rejects(missing.speech.toggle(), /missing or incomplete/);
  assert.equal(missing.speech.snapshot().state, 'idle');
  assert.equal(missing.backend.downloads.length, 0);
  assert.equal(missing.confirmCalls(), 0);

  const relative = await createHarness(context, { configured: 'relative/model' });
  await assert.rejects(relative.speech.toggle(), /absolute directory path/);
  assert.equal(relative.speech.snapshot().state, 'idle');
});

test('owner changes cancel recording without delivering to the new owner', async (context) => {
  const storage = await mkdtemp(path.join(os.tmpdir(), 'omp-local-speech-owner-'));
  context.after(() => rm(storage, { recursive: true, force: true }));
  const model = path.join(storage, 'model');
  await createSparseModel(model);
  const harness = await createHarness(context, { configured: model });
  await harness.speech.toggle();
  harness.setOwner('session-b');
  harness.speech.ownerChanged('session-b');
  assert.equal(harness.speech.snapshot().state, 'idle');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(harness.backend.recorder.cancelled, 1);
  assert.equal(harness.backend.engine!.disposed, false);
  assert.equal(harness.backend.engine!.resetCalls, 1);
  assert.deepEqual(harness.delivered, []);
});

test('recorder failures surface an error and tear down the session', async (context) => {
  const storage = await mkdtemp(path.join(os.tmpdir(), 'omp-local-speech-error-'));
  context.after(() => rm(storage, { recursive: true, force: true }));
  const model = path.join(storage, 'model');
  await createSparseModel(model);
  const harness = await createHarness(context, { configured: model });
  await harness.speech.toggle();
  harness.backend.recorderError!(new Error('microphone unplugged'));
  assert.equal(harness.speech.snapshot().state, 'idle');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(harness.backend.recorder.cancelled, 1);
  assert.equal(harness.backend.engine!.disposed, false);
  assert.equal(harness.backend.engine!.resetCalls, 1);
  assert.deepEqual(
    harness.errors.map((error) => error.message),
    ['microphone unplugged'],
  );
  assert.deepEqual(harness.delivered, []);
});

test('recorder stop failures report an error without delivering text', async (context) => {
  const storage = await mkdtemp(path.join(os.tmpdir(), 'omp-local-speech-stop-'));
  context.after(() => rm(storage, { recursive: true, force: true }));
  const model = path.join(storage, 'model');
  await createSparseModel(model);
  const harness = await createHarness(context, {
    configured: model,
    stopError: new Error('recorder did not stop'),
  });
  await harness.speech.toggle();
  await harness.speech.toggle();
  assert.equal(harness.speech.snapshot().state, 'idle');
  assert.equal(harness.backend.engine!.disposed, false);
  assert.deepEqual(
    harness.errors.map((error) => error.message),
    ['recorder did not stop'],
  );
  assert.deepEqual(harness.delivered, []);
});

test('invalid hosts fail closed before loading the engine or using the network', async (context) => {
  const remote = await createHarness(context, { remote: true });
  await assert.rejects(remote.speech.toggle(), /Remote-SSH and remote workspaces/);
  const other = await createHarness(context, { platform: 'darwin' });
  await assert.rejects(other.speech.toggle(), /Linux audio inputs only/);
  assert.equal(remote.backend.engine, undefined);
  assert.equal(other.backend.engine, undefined);
  assert.equal(remote.confirmCalls(), 0);
  assert.equal(other.confirmCalls(), 0);
});

test('warm preloads an available model and reuses the engine across dictations', async (context) => {
  const storage = await mkdtemp(path.join(os.tmpdir(), 'omp-local-speech-warm-'));
  context.after(() => rm(storage, { recursive: true, force: true }));
  const model = path.join(storage, 'model');
  await createSparseModel(model);
  const harness = await createHarness(context, { configured: model });
  await harness.speech.warm();
  assert.equal(harness.backend.engineCalls, 1);
  assert.equal(harness.backend.recorderCalls, 0);
  assert.equal(harness.speech.snapshot().state, 'idle');
  assert.equal(harness.backend.downloads.length, 0);

  await harness.speech.toggle();
  assert.equal(harness.backend.engineCalls, 1);
  assert.equal(harness.backend.engine!.prepared, 1);
  assert.equal(harness.speech.snapshot().state, 'recording');
  await harness.speech.toggle();
  assert.equal(harness.backend.engine!.disposed, false);

  await harness.speech.toggle();
  assert.equal(harness.backend.engineCalls, 1);
  assert.equal(harness.backend.engine!.prepared, 2);
  assert.equal(harness.speech.snapshot().state, 'recording');
  await harness.speech.cancel();
  assert.equal(harness.backend.engine!.disposed, false);
  await harness.speech.dispose();
  assert.equal(harness.backend.engine!.disposed, true);
});

test('warm never downloads a missing model', async (context) => {
  const harness = await createHarness(context, { confirm: true });
  await harness.speech.warm();
  assert.equal(harness.backend.engine, undefined);
  assert.equal(harness.backend.engineCalls, 0);
  assert.equal(harness.backend.downloads.length, 0);
  assert.equal(harness.confirmCalls(), 0);
});

test('warm replaces an old engine when the configured model changes', async (context) => {
  const storage = await mkdtemp(path.join(os.tmpdir(), 'omp-local-speech-change-'));
  context.after(() => rm(storage, { recursive: true, force: true }));
  const first = path.join(storage, 'first');
  const second = path.join(storage, 'second');
  await createSparseModel(first);
  await createSparseModel(second);
  const harness = await createHarness(context, { configured: first });
  await harness.speech.warm();
  const oldEngine = harness.backend.engine!;
  harness.setConfigured(second);
  await harness.speech.warm();
  assert.equal(oldEngine.disposed, true);
  assert.equal(harness.backend.engineCalls, 2);
  assert.equal(harness.backend.engineDirectory, second);
  assert.equal(harness.backend.recorderCalls, 0);
});
