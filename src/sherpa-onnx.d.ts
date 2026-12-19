declare module 'sherpa-onnx' {
  export interface OnlineTransducerModelConfig {
    encoder: string;
    decoder: string;
    joiner: string;
  }

  export interface OnlineModelConfig {
    transducer: OnlineTransducerModelConfig;
    tokens: string;
    numThreads?: number;
    debug?: boolean;
  }

  export interface OnlineFeatureConfig {
    sampleRate?: number;
    featureDim?: number;
  }

  export interface OnlineEndpointConfig {
    enableEndpoint?: boolean;
  }

  export interface OnlineRecognizerConfig {
    modelConfig: OnlineModelConfig;
    featConfig?: OnlineFeatureConfig;
    endpointConfig?: OnlineEndpointConfig;
    decodingMethod?: string;
    maxActivePaths?: number;
  }

  export interface OnlineRecognizerResult {
    text?: string;
  }

  export interface OnlineStream {
    acceptWaveform(sampleRate: number, samples: Float32Array): void;
    inputFinished(): void;
    free(): void;
  }

  export interface OnlineRecognizer {
    createStream(): OnlineStream;
    isReady(stream: OnlineStream): boolean;
    decode(stream: OnlineStream): void;
    getResult(stream: OnlineStream): OnlineRecognizerResult;
    free(): void;
  }

  export function createOnlineRecognizer(config: OnlineRecognizerConfig): OnlineRecognizer;
}
