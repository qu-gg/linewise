import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  memoryCommand,
  memoryRequestSchema,
  memoryResponseSchema,
  type MemoryRequest,
  type MemorySuccess,
} from './memory-protocol.js';

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type MemoryOperation = DistributiveOmit<MemoryRequest, 'id' | 'sessionId'>;

export async function exchangeMemory(
  directory: string,
  send: (text: string) => Promise<unknown>,
  sessionId: string,
  operation: MemoryOperation,
): Promise<MemorySuccess> {
  const id = randomUUID();
  const requestFile = path.join(directory, `memory-request-${id}.json`);
  const responseFile = path.join(directory, `memory-response-${id}.json`);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    await writeFile(
      requestFile,
      JSON.stringify(memoryRequestSchema.parse({ ...operation, id, sessionId })),
      {
        mode: 0o600,
        flag: 'wx',
      },
    );
    await send(`/${memoryCommand} ${id}`);
    if ((await stat(responseFile)).size > 2 * 1024 * 1024)
      throw new Error('Memory response exceeds the supported size.');
    const result = memoryResponseSchema.parse(JSON.parse(await readFile(responseFile, 'utf8')));
    if (result.id !== id) throw new Error('Memory response identity mismatch.');
    if (!result.ok) throw new Error(result.error);
    return result;
  } finally {
    await Promise.all(
      [requestFile, responseFile, `${responseFile}.tmp`].map((file) => rm(file, { force: true })),
    );
  }
}

export function writeMemoryResponse(directory: string, id: string, body: unknown): Promise<void> {
  const target = path.join(directory, `memory-response-${id}.json`);
  return writeFile(`${target}.tmp`, JSON.stringify(body), { mode: 0o600, flag: 'wx' })
    .then(() => rename(`${target}.tmp`, target))
    .catch(async (error) => {
      await rm(`${target}.tmp`, { force: true });
      throw error;
    });
}
