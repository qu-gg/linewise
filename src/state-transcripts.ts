import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, rename, rm, writeFile, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { transcriptName, type SavedSession } from './state-schema.js';

function transcriptUnavailable(cause: unknown): Error {
  return new Error(
    'OMP session transcript is unavailable. Existing review snapshots have not been overwritten.',
    { cause },
  );
}

async function readBoundedTranscript(handle: FileHandle, maximumBytes: number): Promise<Buffer> {
  const info = await handle.stat();
  if (!info.isFile()) throw new Error('OMP session transcript is not a regular file.');
  if (info.size > maximumBytes)
    throw new Error('OMP session transcript exceeds its storage budget.');
  const buffer = Buffer.alloc(info.size);
  let offset = 0;
  while (offset < info.size) {
    const { bytesRead } = await handle.read(buffer, offset, info.size - offset, offset);
    if (!bytesRead) break;
    offset += bytesRead;
  }
  if (offset !== info.size) throw new Error('OMP session transcript changed while reading.');
  return buffer;
}

export async function readTranscriptFile(
  directory: string,
  file: string,
  maximumBytes: number,
): Promise<Buffer> {
  if (!transcriptName.test(file))
    throw new Error('OMP state contains an invalid transcript reference.');
  let handle: FileHandle;
  try {
    handle = await open(
      path.join(directory, file),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (error) {
    throw transcriptUnavailable(error);
  }
  try {
    return await readBoundedTranscript(handle, maximumBytes);
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === 'OMP session transcript exceeds its storage budget.'
    )
      throw error;
    throw transcriptUnavailable(error);
  } finally {
    await handle.close();
  }
}

export async function writeTranscriptFile(
  directory: string,
  turns: SavedSession['turns'],
): Promise<{ file: string; bytes: number }> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const source = JSON.stringify(turns);
  const file = `${createHash('sha256').update(source).digest('hex').slice(0, 32)}.json`;
  const temporary = path.join(directory, `${file}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, source, { mode: 0o600, flag: 'wx' });
    await rename(temporary, path.join(directory, file));
  } finally {
    await rm(temporary, { force: true });
  }
  return { file, bytes: Buffer.byteLength(source) };
}
