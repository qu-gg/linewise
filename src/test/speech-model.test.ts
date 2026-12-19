import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, open, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  SPEECH_MODEL,
  downloadSpeechModel,
  inspectSpeechModel,
  speechModelDirectory,
  type SpeechModelFile,
} from '../speech-model.js';

async function sparseModel(directory: string): Promise<void> {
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

test('speech model inspection distinguishes missing, incomplete and present files', async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'omp-speech-model-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const directory = speechModelDirectory(root);
  assert.match(directory, /speech[\\/]models[\\/]kroko-en-2025-08-06$/);
  assert.equal(await inspectSpeechModel(directory), 'missing');
  await mkdir(directory, { recursive: true });
  assert.equal(await inspectSpeechModel(directory), 'invalid');
  await sparseModel(directory);
  assert.equal(await inspectSpeechModel(directory), 'ready');
  const first = await open(path.join(directory, SPEECH_MODEL.files[0]!.name), 'w', 0o600);
  try {
    await first.truncate(1);
  } finally {
    await first.close();
  }
  assert.equal(await inspectSpeechModel(directory), 'invalid');
});

function fixtureFile(name: string, bytes: string): SpeechModelFile {
  return {
    name,
    bytes: Buffer.byteLength(bytes),
    sha256: createHash('sha256').update(bytes).digest('hex'),
    url: `https://example.test/${name}`,
  };
}

test('speech model download installs verified files and cleans failed staging', async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'omp-speech-download-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, 'model');
  const files = [fixtureFile('a.bin', 'abc'), fixtureFile('b.txt', 'hello')];
  const bodies = new Map([
    [files[0]!.url, 'abc'],
    [files[1]!.url, 'hello'],
  ]);
  const fetchImpl = (async (input: string | URL | Request) =>
    new Response(bodies.get(String(input)), { status: 200 })) as unknown as typeof fetch;
  const progress: [number, number][] = [];
  await downloadSpeechModel(
    directory,
    (downloaded, total) => progress.push([downloaded, total]),
    new AbortController().signal,
    { files, fetch: fetchImpl },
  );
  assert.equal(await inspectSpeechModel(directory, files), 'ready');
  assert.equal(await readFile(path.join(directory, 'a.bin'), 'utf8'), 'abc');
  assert.deepEqual(progress.at(-1), [8, 8]);

  const wrongHash = [{ ...files[0]!, sha256: '0'.repeat(64) }];
  await assert.rejects(
    downloadSpeechModel(directory, () => {}, new AbortController().signal, {
      files: wrongHash,
      fetch: fetchImpl,
    }),
    /failed its SHA-256/,
  );
  assert.equal(
    (await readdir(root)).some((name) => name.startsWith('.download-')),
    false,
  );
  await assert.rejects(
    downloadSpeechModel(directory, () => {}, new AbortController().signal, {
      files: [{ ...files[0]!, bytes: 2 }],
      fetch: fetchImpl,
    }),
    /larger than expected/,
  );
  await assert.rejects(
    downloadSpeechModel(directory, () => {}, new AbortController().signal, {
      files: [{ ...files[0]!, bytes: 5 }],
      fetch: fetchImpl,
    }),
    /expected 5/,
  );
  await assert.rejects(
    downloadSpeechModel(directory, () => {}, new AbortController().signal, {
      files: [files[0]!],
      fetch: (async () => new Response(null, { status: 503 })) as unknown as typeof fetch,
    }),
    /HTTP 503/,
  );
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(
    downloadSpeechModel(directory, () => {}, aborted.signal, {
      files: [files[0]!],
      fetch: (async () => {
        throw new DOMException('Aborted', 'AbortError');
      }) as unknown as typeof fetch,
    }),
    /Aborted/,
  );
  const filePath = path.join(root, 'not-a-directory');
  await writeFile(filePath, 'x');
  assert.equal(await inspectSpeechModel(filePath), 'invalid');
});
