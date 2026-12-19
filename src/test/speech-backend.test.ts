import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSherpaSpeechBackend } from '../speech-backend.js';

const workerPath = fileURLToPath(new URL('./speech-backend-worker.js', import.meta.url));

async function tick(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 2000;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, 'timed out waiting for worker event');
    await tick();
  }
}

test('speech backend worker handles audio, prepare, reset, finish and disposal', async (context) => {
  const backend = createSherpaSpeechBackend({ workerPath });
  const partial: string[] = [];
  const errors: Error[] = [];
  const engine = await backend.createEngine('model-a', {
    partial: (text) => partial.push(text),
    error: (error) => errors.push(error),
  });
  context.after(() => engine.dispose());
  engine.accept(new Float32Array(3));
  await waitFor(() => partial.length === 1);
  assert.deepEqual(partial, ['3']);
  assert.equal(engine.partial(), '3');
  assert.equal(await engine.finish(), '3');
  await engine.prepare('model-a');
  engine.accept(new Float32Array(2));
  await tick();
  assert.equal(await engine.finish(), '2');
  engine.accept(new Float32Array(4));
  engine.reset();
  engine.accept(new Float32Array(1));
  await tick();
  assert.equal(await engine.finish(), '1');
  const pending = engine.finish();
  engine.dispose();
  await assert.rejects(pending, /stopped/);
  assert.deepEqual(errors, []);
});

test('speech backend reports worker load failures and crashes', async (context) => {
  const backend = createSherpaSpeechBackend({ workerPath });
  await assert.rejects(
    backend.createEngine('not-loaded', {
      partial: () => assert.fail('No partial expected.'),
      error: () => assert.fail('No asynchronous error expected during load.'),
    }),
    /load failed/,
  );

  const errors: Error[] = [];
  const engine = await backend.createEngine('model-b', {
    partial: () => assert.fail('No partial expected after failure.'),
    error: (error) => errors.push(error),
  });
  context.after(() => engine.dispose());
  engine.accept(new Float32Array([-1]));
  await waitFor(() => errors.length === 1);
  assert.match(errors[0]!.message, /fixture worker crashed/);
  engine.accept(new Float32Array(1));
  await assert.rejects(engine.finish(), /not available/);
});

test('speech backend download adapter rejects an aborted signal', async (context) => {
  const backend = createSherpaSpeechBackend({ workerPath });
  const root = await mkdtemp(path.join(os.tmpdir(), 'omp-speech-backend-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(
    backend.downloadModel(path.join(root, 'model'), () => {}, aborted.signal),
    /abort/i,
  );
});
