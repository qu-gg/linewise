import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, rename, rm, stat, type FileHandle } from 'node:fs/promises';
import path from 'node:path';

export interface SpeechModelFile {
  name: string;
  bytes: number;
  sha256: string;
  url: string;
}

export const SPEECH_MODEL = {
  id: 'kroko-en-2025-08-06',
  label: 'Kroko English streaming model',
  source: 'https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-en-kroko-2025-08-06',
  license: 'CC-BY-SA 4.0',
  files: [
    {
      name: 'encoder.onnx',
      bytes: 70_092_599,
      sha256: 'd4881c57449d581e0770fd53fa66c2fdc6cd167d92ece7c715e603defc96d9d4',
      url: 'https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-en-kroko-2025-08-06/resolve/main/encoder.onnx',
    },
    {
      name: 'decoder.onnx',
      bytes: 617_488,
      sha256: '455ba38466fce8d5a57e7db68a323b684079ca4d9e1dd93a740d9b2429aae3b1',
      url: 'https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-en-kroko-2025-08-06/resolve/main/decoder.onnx',
    },
    {
      name: 'joiner.onnx',
      bytes: 336_817,
      sha256: 'd406f616736350e2a7df3e39398b78eb2fc1a2ca6973a19d3853fa3227e25b52',
      url: 'https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-en-kroko-2025-08-06/resolve/main/joiner.onnx',
    },
    {
      name: 'tokens.txt',
      bytes: 6_310,
      sha256: '396dbeb5f4858875690716084f54e90d339679d0ba3e6b5b584f3d7589254d2d',
      url: 'https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-en-kroko-2025-08-06/resolve/main/tokens.txt',
    },
  ] satisfies SpeechModelFile[],
  get bytes() {
    return this.files.reduce((total, file) => total + file.bytes, 0);
  },
} as const;

export const SPEECH_MODEL_DOWNLOAD_MESSAGE = `Download the 71 MB ${SPEECH_MODEL.label} (${SPEECH_MODEL.license}) for local dictation?`;
export const SPEECH_MODEL_DOWNLOAD_DETAIL = `Audio is processed locally and never uploaded. The model is fetched once from ${SPEECH_MODEL.source} into Linewise private storage and reused for later dictation. Model license: ${SPEECH_MODEL.license}.`;

export function speechModelDirectory(storageRoot: string): string {
  return path.join(storageRoot, 'speech', 'models', SPEECH_MODEL.id);
}

export type SpeechModelStatus = 'ready' | 'missing' | 'invalid';

export async function inspectSpeechModel(
  directory: string,
  files: readonly SpeechModelFile[] = SPEECH_MODEL.files,
): Promise<SpeechModelStatus> {
  try {
    const info = await stat(directory);
    if (!info.isDirectory()) return 'invalid';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
    throw error;
  }
  for (const file of files) {
    try {
      const info = await stat(path.join(directory, file.name));
      if (!info.isFile() || info.size !== file.bytes) return 'invalid';
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'invalid';
      throw error;
    }
  }
  return 'ready';
}

function responseBody(response: Response, file: SpeechModelFile): ReadableStream<Uint8Array> {
  if (!response.ok || !response.body)
    throw new Error(`${file.name}: HTTP ${response.status} from ${file.url}`);
  return response.body;
}

async function streamResponse(
  body: ReadableStream<Uint8Array>,
  handle: FileHandle,
  file: SpeechModelFile,
  onChunk: (value: Uint8Array) => void,
): Promise<number> {
  const reader = body.getReader();
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value?.byteLength) continue;
    bytes += value.byteLength;
    if (bytes > file.bytes) throw new Error(`${file.name} was larger than expected.`);
    await handle.write(value);
    onChunk(value);
  }
  return bytes;
}

async function downloadSpeechFile(
  file: SpeechModelFile,
  target: string,
  signal: AbortSignal,
  fetchImpl: typeof fetch,
): Promise<void> {
  const response = await fetchImpl(file.url, { signal });
  const body = responseBody(response, file);
  const handle = await open(target, 'wx', 0o600);
  const hash = createHash('sha256');
  let bytes: number;
  try {
    bytes = await streamResponse(body, handle, file, (value) => hash.update(value));
  } finally {
    await handle.close();
  }
  if (bytes !== file.bytes)
    throw new Error(`${file.name} was ${bytes} bytes; expected ${file.bytes}.`);
  if (hash.digest('hex') !== file.sha256) throw new Error(`${file.name} failed its SHA-256 check.`);
}

export interface SpeechDownloadOptions {
  fetch?: typeof fetch;
  files?: readonly SpeechModelFile[];
}

export async function downloadSpeechModel(
  directory: string,
  onProgress: (downloaded: number, total: number) => void,
  signal: AbortSignal,
  options: SpeechDownloadOptions = {},
): Promise<void> {
  const files = options.files ?? SPEECH_MODEL.files;
  const fetchImpl = options.fetch ?? fetch;
  const total = files.reduce((sum, file) => sum + file.bytes, 0);
  const parent = path.dirname(directory);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const staging = path.join(parent, `.download-${randomUUID()}`);
  await mkdir(staging, { mode: 0o700 });
  let downloaded = 0;
  onProgress(0, total);
  try {
    for (const file of files) {
      await downloadSpeechFile(file, path.join(staging, file.name), signal, fetchImpl);
      downloaded += file.bytes;
      onProgress(downloaded, total);
    }
    if ((await inspectSpeechModel(directory, files)) === 'ready') {
      await rm(staging, { recursive: true, force: true });
      return;
    }
    await rm(directory, { recursive: true, force: true });
    await rename(staging, directory);
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}
