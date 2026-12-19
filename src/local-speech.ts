import path from 'node:path';
import { decodePcm16Le } from './speech-audio.js';
import { replaceControlCharacters } from './speech-text.js';
import { inspectSpeechModel, speechModelDirectory } from './speech-model.js';
import type {
  SpeechBackend,
  SpeechEngine,
  SpeechRecorder,
  SpeechSnapshot,
  SpeechState,
} from './speech-contract.js';

export interface LocalSpeechOptions {
  backend: SpeechBackend;
  storageRoot: string;
  configuredModel: () => string;
  owner: () => string;
  publish: () => void;
  deliver: (owner: string, text: string) => void;
  onError: (error: Error) => void;
  confirmDownload: () => Promise<boolean>;
  runWithProgress: <Result>(
    title: string,
    task: (
      report: (downloaded: number, total: number) => void,
      signal: AbortSignal,
    ) => Promise<Result>,
    signal?: AbortSignal,
  ) => Promise<Result>;
  platform?: () => NodeJS.Platform;
  remote?: () => boolean;
  now?: () => number;
}

interface EngineLoad {
  directory: string;
  promise: Promise<SpeechEngine>;
}

const PARTIAL_INTERVAL_MS = 150;

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

export function cleanDictationText(value: string): string {
  return replaceControlCharacters(value).replace(/\s+/g, ' ').trim();
}

export class LocalSpeech {
  private state: SpeechState = 'idle';
  private text = '';
  private generation = 0;
  private sessionOwner: string | undefined;
  private engine: SpeechEngine | undefined;
  private engineDirectory: string | undefined;
  private engineLoading: EngineLoad | undefined;
  private recorder: SpeechRecorder | undefined;
  private carry: Buffer | undefined;
  private lastPartial = '';
  private lastPublish = 0;
  private downloadAbort: AbortController | undefined;
  private warmChecked: string | undefined;
  private closed = false;

  constructor(private readonly options: LocalSpeechOptions) {}

  snapshot(): SpeechSnapshot {
    return { state: this.state, text: this.text };
  }

  async toggle(): Promise<void> {
    if (this.state === 'recording') {
      await this.stop();
      return;
    }
    if (this.state !== 'idle') return;
    await this.start();
  }

  ownerChanged(owner: string): void {
    if (this.state === 'idle') return;
    if (this.sessionOwner !== undefined && this.sessionOwner !== owner) {
      void this.cancel();
    }
  }

  /** Preload an already available model without prompting or downloading. */
  async warm(): Promise<void> {
    if (this.closed || this.state !== 'idle' || this.engineLoading) return;
    if (this.options.remote?.()) return;
    if ((this.options.platform ?? (() => process.platform))() !== 'linux') return;
    const configured = this.options.configuredModel().trim();
    if (configured && !path.isAbsolute(configured)) return;
    const directory = configured || speechModelDirectory(this.options.storageRoot);
    if (this.engine) {
      if (this.engineDirectory === directory) return;
      this.dropEngine();
      this.warmChecked = undefined;
    }
    if (this.warmChecked === directory) return;
    this.warmChecked = directory;
    if ((await inspectSpeechModel(directory)) !== 'ready') return;
    if (this.closed || this.state !== 'idle' || this.engine || this.engineLoading) return;
    try {
      await this.acquireEngine(directory);
    } catch {
      // Background preload is silent; an explicit start retries and reports failures.
    }
  }

  async cancel(): Promise<void> {
    this.generation += 1;
    this.downloadAbort?.abort();
    this.downloadAbort = undefined;
    const recorder = this.recorder;
    const wasActive = this.state !== 'idle';
    this.recorder = undefined;
    this.state = 'idle';
    this.text = '';
    this.sessionOwner = undefined;
    this.carry = undefined;
    this.lastPartial = '';
    if (wasActive) this.engine?.reset();
    if (wasActive) this.publish();
    if (recorder) {
      try {
        await recorder.cancel();
      } catch {
        // The process may already have exited; cancellation is still complete.
      }
    }
  }

  async dispose(): Promise<void> {
    this.closed = true;
    await this.cancel();
    this.dropEngine();
  }

  private publish(): void {
    this.options.publish();
  }

  private setState(state: SpeechState): void {
    this.state = state;
    this.publish();
  }

  private dropEngine(): void {
    const engine = this.engine;
    this.engine = undefined;
    this.engineDirectory = undefined;
    engine?.dispose();
  }

  private async acquireEngine(directory: string): Promise<SpeechEngine> {
    if (this.engine && this.engineDirectory === directory) {
      try {
        await this.engine.prepare(directory);
        return this.engine;
      } catch (error) {
        if (this.engineDirectory === directory) this.dropEngine();
        throw error;
      }
    }
    if (this.engine) this.dropEngine();
    let task = this.engineLoading;
    if (task && task.directory !== directory) task = undefined;
    if (!task) {
      const promise = this.options.backend.createEngine(directory, {
        partial: (text) => this.onPartial(text),
        error: (error) => this.onEngineError(error),
      });
      const created: EngineLoad = { directory, promise };
      this.engineLoading = created;
      void promise.then(
        (engine) => {
          if (this.engineLoading === created) this.engineLoading = undefined;
          if (this.closed || this.engine || this.engineLoading) {
            engine.dispose();
            return;
          }
          this.engine = engine;
          this.engineDirectory = directory;
        },
        () => {
          if (this.engineLoading === created) this.engineLoading = undefined;
        },
      );
      task = created;
    }
    const engine = await task.promise;
    if (this.engine && this.engineDirectory === directory) return this.engine;
    engine.dispose();
    throw new Error('Local speech engine was replaced.');
  }

  private failStart(generation: number, disposeEngine = false): void {
    if (this.generation !== generation) return;
    this.generation += 1;
    const recorder = this.recorder;
    this.recorder = undefined;
    if (recorder) void recorder.cancel().catch(() => {});
    if (disposeEngine) this.dropEngine();
    else this.engine?.reset();
    this.state = 'idle';
    this.text = '';
    this.sessionOwner = undefined;
    this.carry = undefined;
    this.lastPartial = '';
    this.publish();
  }

  private async start(): Promise<void> {
    if (this.options.remote?.())
      throw new Error(
        'Local dictation needs microphone access on this machine. Remote-SSH and remote workspaces are not supported.',
      );
    const platform = (this.options.platform ?? (() => process.platform))();
    if (platform !== 'linux')
      throw new Error('Local dictation capture is currently supported on Linux audio inputs only.');
    const generation = ++this.generation;
    const owner = this.options.owner();
    this.sessionOwner = owner;
    this.text = '';
    this.carry = undefined;
    this.lastPartial = '';
    this.setState('starting');

    let directory: string | undefined;
    try {
      directory = await this.resolveModel(generation);
    } catch (error) {
      this.failStart(generation);
      throw error;
    }
    if (this.generation !== generation) return;
    if (!directory || this.options.owner() !== owner) {
      this.failStart(generation);
      return;
    }

    this.setState('starting');
    let engine: SpeechEngine;
    try {
      engine = await this.acquireEngine(directory);
    } catch (error) {
      this.failStart(generation, true);
      throw new Error(`Could not start local dictation: ${asError(error).message}`, {
        cause: error,
      });
    }
    if (this.generation !== generation) {
      engine.reset();
      return;
    }
    this.engine = engine;
    this.text = '';
    this.lastPartial = '';
    this.carry = undefined;

    let recorder: SpeechRecorder;
    try {
      recorder = await this.options.backend.startRecorder(
        (chunk) => this.onAudio(generation, chunk),
        (error) => this.onRecorderError(generation, error),
      );
    } catch (error) {
      this.failStart(generation);
      throw error;
    }
    if (this.generation !== generation) {
      try {
        await recorder.stop();
      } catch {
        // The recorder is being discarded after cancellation.
      }
      this.engine?.reset();
      return;
    }
    this.recorder = recorder;
    this.setState('recording');
  }

  private async resolveModel(generation: number): Promise<string | undefined> {
    const configured = this.options.configuredModel().trim();
    if (configured) {
      if (!path.isAbsolute(configured))
        throw new Error('omp.speech.modelPath must be an absolute directory path.');
      if ((await inspectSpeechModel(configured)) !== 'ready')
        throw new Error(
          `The local speech model at ${configured} is missing or incomplete. It needs encoder.onnx, decoder.onnx, joiner.onnx and tokens.txt.`,
        );
      return configured;
    }
    const directory = speechModelDirectory(this.options.storageRoot);
    if ((await inspectSpeechModel(directory)) === 'ready') return directory;
    if (!(await this.options.confirmDownload())) return undefined;
    if (this.generation !== generation) return undefined;
    this.setState('downloading');
    const controller = new AbortController();
    this.downloadAbort = controller;
    try {
      await this.options.runWithProgress(
        'Downloading local dictation model',
        (report, signal) => this.options.backend.downloadModel(directory, report, signal),
        controller.signal,
      );
    } catch (error) {
      if (isAbortError(error) || controller.signal.aborted) return undefined;
      throw new Error(
        `The local dictation model could not be downloaded: ${asError(error).message}`,
        {
          cause: error,
        },
      );
    } finally {
      if (this.downloadAbort === controller) this.downloadAbort = undefined;
    }
    if (this.generation !== generation) return undefined;
    if ((await inspectSpeechModel(directory)) !== 'ready')
      throw new Error('The local dictation model download is incomplete.');
    return directory;
  }

  private onPartial(raw: string): void {
    if (this.state !== 'recording' && this.state !== 'starting') return;
    const text = raw.trim();
    if (text === this.lastPartial) return;
    this.lastPartial = text;
    this.text = text;
    const now = (this.options.now ?? Date.now)();
    if (now - this.lastPublish >= PARTIAL_INTERVAL_MS) {
      this.lastPublish = now;
      this.publish();
    }
  }

  private onAudio(generation: number, chunk: Buffer): void {
    if (generation !== this.generation || !this.engine) return;
    if (!['starting', 'recording', 'transcribing'].includes(this.state)) return;
    const decoded = decodePcm16Le(chunk, this.carry);
    this.carry = decoded.carry;
    if (!decoded.samples.length) return;
    try {
      this.engine.accept(decoded.samples);
    } catch (error) {
      this.onRecorderError(generation, asError(error));
    }
  }

  private async stop(): Promise<void> {
    if (this.state !== 'recording') return;
    const generation = this.generation;
    const owner = this.sessionOwner;
    const recorder = this.recorder;
    const engine = this.engine;
    this.recorder = undefined;
    this.setState('transcribing');

    let failure: Error | undefined;
    let engineFailed = false;
    try {
      await recorder?.stop();
    } catch (error) {
      failure = asError(error);
    }
    let final = '';
    if (this.generation === generation && engine) {
      try {
        final = cleanDictationText(await engine.finish());
      } catch (error) {
        failure ??= asError(error);
        engineFailed = true;
      }
    }
    if (this.generation !== generation) return;
    if (engineFailed && this.engine === engine) this.dropEngine();
    this.state = 'idle';
    this.text = '';
    this.sessionOwner = undefined;
    this.carry = undefined;
    this.lastPartial = '';
    this.publish();
    if (failure) {
      this.options.onError(failure);
      return;
    }
    if (final && owner && this.options.owner() === owner) this.options.deliver(owner, final);
  }

  private failActive(error: Error, disposeEngine: boolean): void {
    this.generation += 1;
    const engine = this.engine;
    const recorder = this.recorder;
    this.recorder = undefined;
    this.state = 'idle';
    this.text = '';
    this.sessionOwner = undefined;
    this.carry = undefined;
    this.lastPartial = '';
    if (recorder) void recorder.cancel().catch(() => {});
    if (disposeEngine) this.dropEngine();
    else engine?.reset();
    this.publish();
    this.options.onError(error);
  }

  private onRecorderError(generation: number, error: Error): void {
    if (generation !== this.generation || this.state === 'idle') return;
    this.failActive(error, false);
  }

  private onEngineError(error: Error): void {
    if (this.state === 'idle') {
      this.dropEngine();
      return;
    }
    this.failActive(error, true);
  }
}
