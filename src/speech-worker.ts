import { parentPort } from 'node:worker_threads';
import path from 'node:path';
import { SPEECH_SAMPLE_RATE } from './speech-contract.js';
import * as sherpa from 'sherpa-onnx';
import type { OnlineRecognizer, OnlineStream } from 'sherpa-onnx';

const TAIL_PADDING_SAMPLES = Math.round(SPEECH_SAMPLE_RATE * 1.2);

export type WorkerRequest =
  | { type: 'load'; id: number; directory: string }
  | { type: 'audio'; samples: Float32Array }
  | { type: 'finish'; id: number }
  | { type: 'reset' }
  | { type: 'dispose' };

export type WorkerResponse =
  | { type: 'ready'; id: number }
  | { type: 'partial'; text: string }
  | { type: 'final'; id: number; text: string }
  | { type: 'error'; id?: number; message: string };

export interface SpeechWorkerPort {
  on(event: 'message', listener: (message: WorkerRequest) => void): unknown;
  postMessage(message: WorkerResponse): void;
  close(): void;
}

export type RecognizerFactory = (directory: string) => OnlineRecognizer;

function createSherpaRecognizer(directory: string): OnlineRecognizer {
  return sherpa.createOnlineRecognizer({
    modelConfig: {
      transducer: {
        encoder: path.join(directory, 'encoder.onnx'),
        decoder: path.join(directory, 'decoder.onnx'),
        joiner: path.join(directory, 'joiner.onnx'),
      },
      tokens: path.join(directory, 'tokens.txt'),
      numThreads: 1,
      debug: false,
    },
    featConfig: { sampleRate: SPEECH_SAMPLE_RATE, featureDim: 80 },
    endpointConfig: { enableEndpoint: false },
    decodingMethod: 'greedy_search',
    maxActivePaths: 4,
  });
}

export class SpeechWorker {
  private recognizer: OnlineRecognizer | undefined;
  private stream: OnlineStream | undefined;
  private loadedDirectory = '';
  private text = '';

  constructor(
    private readonly port: SpeechWorkerPort,
    private readonly createRecognizer: RecognizerFactory = createSherpaRecognizer,
  ) {}

  handleMessage(message: WorkerRequest): void {
    try {
      switch (message.type) {
        case 'load':
          this.load(message.directory);
          this.send({ type: 'ready', id: message.id });
          break;
        case 'audio':
          this.accept(message.samples);
          break;
        case 'finish':
          this.finish(message.id);
          break;
        case 'reset':
          this.reset();
          break;
        case 'dispose':
          this.dispose();
          break;
      }
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      const id = 'id' in message ? message.id : undefined;
      this.send({ type: 'error', ...(id === undefined ? {} : { id }), message: failure.message });
    }
  }

  private send(message: WorkerResponse): void {
    this.port.postMessage(message);
  }

  private resultText(): string {
    if (!this.recognizer || !this.stream) return '';
    const result = this.recognizer.getResult(this.stream);
    return typeof result.text === 'string' ? result.text : '';
  }

  private load(directory: string): void {
    if (this.loadedDirectory !== directory) {
      this.stream?.free();
      this.stream = undefined;
      this.recognizer?.free();
      this.recognizer = undefined;
      this.recognizer = this.createRecognizer(directory);
      this.loadedDirectory = directory;
    }
    this.stream?.free();
    if (!this.recognizer) throw new Error('The local speech recognizer is not loaded.');
    this.stream = this.recognizer.createStream();
    this.text = '';
  }

  private accept(samples: Float32Array): void {
    if (!this.recognizer || !this.stream) return;
    this.stream.acceptWaveform(SPEECH_SAMPLE_RATE, samples);
    while (this.recognizer.isReady(this.stream)) this.recognizer.decode(this.stream);
    const next = this.resultText();
    if (next !== this.text) {
      this.text = next;
      this.send({ type: 'partial', text: next });
    }
  }

  private finish(id: number): void {
    if (!this.recognizer || !this.stream) throw new Error('The local speech stream is not ready.');
    this.accept(new Float32Array(TAIL_PADDING_SAMPLES));
    this.stream.inputFinished();
    while (this.recognizer.isReady(this.stream)) this.recognizer.decode(this.stream);
    const finalText = this.resultText().trim();
    this.reset();
    this.send({ type: 'final', id, text: finalText });
  }

  private reset(): void {
    this.stream?.free();
    this.stream = undefined;
    this.text = '';
  }

  private dispose(): void {
    this.reset();
    this.recognizer?.free();
    this.recognizer = undefined;
    this.loadedDirectory = '';
    this.port.close();
  }
}

export function startSpeechWorker(
  port: SpeechWorkerPort,
  createRecognizer?: RecognizerFactory,
): SpeechWorker {
  const worker = new SpeechWorker(port, createRecognizer);
  port.on('message', (message) => worker.handleMessage(message));
  return worker;
}

if (parentPort) startSpeechWorker(parentPort as SpeechWorkerPort);
