export const SPEECH_SAMPLE_RATE = 16_000;

export type SpeechState = 'idle' | 'downloading' | 'starting' | 'recording' | 'transcribing';

export interface SpeechSnapshot {
  state: SpeechState;
  text: string;
}

export interface SpeechEngineHandlers {
  partial(text: string): void;
  error(error: Error): void;
}

export interface SpeechEngine {
  prepare(directory: string): Promise<void>;
  accept(samples: Float32Array): void;
  partial(): string;
  finish(): Promise<string>;
  reset(): void;
  dispose(): void;
}

export interface SpeechRecorder {
  stop(): Promise<void>;
  cancel(): Promise<void>;
}

export interface SpeechBackend {
  createEngine(modelDirectory: string, handlers: SpeechEngineHandlers): Promise<SpeechEngine>;
  startRecorder(
    onAudio: (chunk: Buffer) => void,
    onError: (error: Error) => void,
  ): Promise<SpeechRecorder>;
  downloadModel(
    directory: string,
    onProgress: (downloaded: number, total: number) => void,
    signal: AbortSignal,
  ): Promise<void>;
}
