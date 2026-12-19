import { Worker } from 'node:worker_threads';
import { startMicrophoneRecorder } from './microphone.js';
import { downloadSpeechModel } from './speech-model.js';
import type {
  SpeechBackend,
  SpeechEngine,
  SpeechEngineHandlers,
  SpeechRecorder,
} from './speech-contract.js';

type WorkerMessage =
  | { type: 'ready'; id: number }
  | { type: 'partial'; text: string }
  | { type: 'final'; id: number; text: string }
  | { type: 'error'; id?: number; message: string }
  | { type: 'reset' };

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

export interface SpeechBackendOptions {
  workerPath: string;
}

class WorkerSpeechEngine implements SpeechEngine {
  private readonly pending = new Map<number, Pending>();
  private sequence = 0;
  private current = '';
  private loaded = false;
  private disposed = false;
  private failed = false;

  private constructor(
    private readonly worker: Worker,
    private readonly handlers: SpeechEngineHandlers,
  ) {
    this.worker.on('message', (message: WorkerMessage) => this.onMessage(message));
    this.worker.on('error', (error) => this.fail(error));
    this.worker.on('exit', (code) => {
      if (!this.disposed)
        this.fail(new Error(`Local speech worker stopped unexpectedly (${code}).`));
    });
  }

  static async create(
    workerPath: string,
    directory: string,
    handlers: SpeechEngineHandlers,
  ): Promise<WorkerSpeechEngine> {
    const worker = new Worker(workerPath);
    const engine = new WorkerSpeechEngine(worker, handlers);
    try {
      await engine.request<void>('load', { directory });
      engine.loaded = true;
      return engine;
    } catch (error) {
      engine.dispose();
      throw error;
    }
  }

  private request<Result>(
    type: 'load' | 'finish',
    payload: { directory: string } | Record<string, never>,
  ): Promise<Result> {
    if (this.disposed || this.failed)
      return Promise.reject(new Error('Local speech worker is not available.'));
    const id = ++this.sequence;
    return new Promise<Result>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      try {
        this.worker.postMessage({ type, id, ...payload });
      } catch (error) {
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private onMessage(message: WorkerMessage): void {
    switch (message.type) {
      case 'partial':
        this.current = message.text;
        this.handlers.partial(message.text);
        break;
      case 'ready': {
        const pending = this.pending.get(message.id);
        if (!pending) break;
        this.pending.delete(message.id);
        pending.resolve(undefined);
        break;
      }
      case 'final': {
        const pending = this.pending.get(message.id);
        if (!pending) break;
        this.pending.delete(message.id);
        this.current = message.text;
        pending.resolve(message.text);
        break;
      }
      case 'error': {
        const error = new Error(message.message);
        if (message.id !== undefined) {
          const pending = this.pending.get(message.id);
          if (pending) {
            this.pending.delete(message.id);
            pending.reject(error);
          }
        } else this.fail(error);
        break;
      }
    }
  }

  private fail(error: Error): void {
    if (this.failed || this.disposed) return;
    this.failed = true;
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
    if (this.loaded) this.handlers.error(error);
  }

  async prepare(directory: string): Promise<void> {
    this.current = '';
    await this.request<void>('load', { directory });
    this.loaded = true;
  }

  accept(samples: Float32Array): void {
    if (this.disposed || this.failed || !samples.length) return;
    try {
      this.worker.postMessage({ type: 'audio', samples });
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)));
    }
  }

  partial(): string {
    return this.current;
  }

  finish(): Promise<string> {
    return this.request<string>('finish', {});
  }
  reset(): void {
    if (this.disposed || this.failed) return;
    this.current = '';
    try {
      this.worker.postMessage({ type: 'reset' });
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)));
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    try {
      this.worker.postMessage({ type: 'dispose' });
    } catch {
      // Ignore a worker that already exited.
    }
    for (const pending of this.pending.values()) {
      pending.reject(new Error('Local speech worker stopped.'));
    }
    this.pending.clear();
    void this.worker.terminate().catch(() => {});
  }
}

export function createSherpaSpeechBackend(options: SpeechBackendOptions): SpeechBackend {
  return {
    createEngine: (directory, handlers) =>
      WorkerSpeechEngine.create(options.workerPath, directory, handlers),
    startRecorder: (onAudio, onError): Promise<SpeechRecorder> =>
      startMicrophoneRecorder(onAudio, onError),
    downloadModel: (directory, onProgress, signal) =>
      downloadSpeechModel(directory, onProgress, signal),
  };
}
