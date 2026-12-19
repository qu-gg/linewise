import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SpeechWorker,
  startSpeechWorker,
  type SpeechWorkerPort,
  type WorkerRequest,
  type WorkerResponse,
} from '../speech-worker.js';
import type { OnlineRecognizer, OnlineStream } from 'sherpa-onnx';

class FakeStream implements OnlineStream {
  text = '';
  decoded = 0;
  freed = 0;
  finished = false;
  samples: Float32Array[] = [];

  acceptWaveform(_sampleRate: number, samples: Float32Array): void {
    this.samples.push(samples);
    this.text = 'partial';
  }

  inputFinished(): void {
    this.finished = true;
  }

  free(): void {
    this.freed += 1;
  }
}

class FakeRecognizer implements OnlineRecognizer {
  streams: FakeStream[] = [];
  freed = 0;
  constructor(private readonly streamsPerCall: FakeStream[] = []) {}

  createStream(): OnlineStream {
    const stream = this.streamsPerCall.shift() ?? new FakeStream();
    this.streams.push(stream);
    return stream;
  }

  isReady(stream: OnlineStream): boolean {
    return (stream as FakeStream).decoded === 0;
  }

  decode(stream: OnlineStream): void {
    (stream as FakeStream).decoded += 1;
  }

  getResult(stream: OnlineStream): { text?: string } {
    return { text: (stream as FakeStream).text };
  }

  free(): void {
    this.freed += 1;
  }
}

function fakePort() {
  const messages: WorkerResponse[] = [];
  let listener: ((message: WorkerRequest) => void) | undefined;
  let closed = 0;
  const port: SpeechWorkerPort = {
    on: (_event, next) => {
      listener = next;
    },
    postMessage: (message) => messages.push(message),
    close: () => {
      closed += 1;
    },
  };
  return {
    port,
    messages,
    send: (message: WorkerRequest) => listener?.(message),
    closed: () => closed,
  };
}

test('speech worker decodes, emits partial/final text, resets and disposes recognizers', () => {
  const fixture = fakePort();
  const recognizers: FakeRecognizer[] = [];
  startSpeechWorker(fixture.port, () => {
    const recognizer = new FakeRecognizer();
    recognizers.push(recognizer);
    return recognizer;
  });
  fixture.send({ type: 'audio', samples: new Float32Array(2) });
  assert.deepEqual(fixture.messages, []);
  fixture.send({ type: 'load', id: 1, directory: 'model-a' });
  assert.deepEqual(fixture.messages, [{ type: 'ready', id: 1 }]);
  fixture.send({ type: 'audio', samples: new Float32Array(500) });
  assert.deepEqual(fixture.messages.at(-1), { type: 'partial', text: 'partial' });
  fixture.send({ type: 'audio', samples: new Float32Array(500) });
  assert.equal(fixture.messages.length, 2);
  fixture.send({ type: 'finish', id: 2 });
  assert.deepEqual(fixture.messages.at(-1), { type: 'final', id: 2, text: 'partial' });
  fixture.send({ type: 'load', id: 3, directory: 'model-a' });
  assert.equal(recognizers.length, 1);
  fixture.send({ type: 'load', id: 4, directory: 'model-b' });
  assert.equal(recognizers.length, 2);
  assert.equal(recognizers[0]!.freed, 1);
  fixture.send({ type: 'reset' });
  fixture.send({ type: 'dispose' });
  assert.equal(recognizers[1]!.freed, 1);
  assert.equal(fixture.closed(), 1);
});

test('speech worker reports message errors and non-Error failures', () => {
  const fixture = fakePort();
  const worker = startSpeechWorker(fixture.port, () => {
    throw new Error('model failed');
  });
  fixture.send({ type: 'finish', id: 7 });
  assert.deepEqual(fixture.messages.at(-1), {
    type: 'error',
    id: 7,
    message: 'The local speech stream is not ready.',
  });
  fixture.send({ type: 'load', id: 8, directory: 'broken' });
  assert.deepEqual(fixture.messages.at(-1), { type: 'error', id: 8, message: 'model failed' });
  worker.handleMessage({ type: 'load', id: 9, directory: 'broken' });

  const throwing = fakePort();
  const throwingPort: SpeechWorkerPort = {
    ...throwing.port,
    close: () => {
      throw new Error('close failed');
    },
  };
  const second = new SpeechWorker(throwingPort, () => {
    throw 'not an error';
  });
  second.handleMessage({ type: 'load', id: 10, directory: 'bad' });
  second.handleMessage({ type: 'dispose' });
});
