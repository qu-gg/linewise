import { appendFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';

export const CHILD_EVENT_FILE_BYTES = 512 * 1024;

export function boundedChildEvents(text: string, limit = CHILD_EVENT_FILE_BYTES): string {
  const lines = text.split('\n').filter((line) => line.trim());
  const kept: string[] = [];
  let bytes = 0;
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index]!;
    const size = Buffer.byteLength(line) + 1;
    if (bytes + size > limit) break;
    kept.unshift(line);
    bytes += size;
  }
  return kept.length ? `${kept.join('\n')}\n` : '';
}

export async function appendChildEvent(directory: string, line: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, 'children.jsonl');
  const info = await stat(file).catch(() => undefined);
  if (info && info.size + Buffer.byteLength(line) + 1 > CHILD_EVENT_FILE_BYTES) {
    const text = await readFile(file, 'utf8').catch(() => '');
    const keep = Math.max(0, CHILD_EVENT_FILE_BYTES - Buffer.byteLength(line) - 1);
    await writeFile(file, boundedChildEvents(text, keep), { mode: 0o600 });
  }
  await appendFile(file, `${line}\n`, { mode: 0o600 });
}

export function appendChildEventSync(directory: string, line: string): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, 'children.jsonl');
  const info = statSync(file, { throwIfNoEntry: false });
  if (info && info.size + Buffer.byteLength(line) + 1 > CHILD_EVENT_FILE_BYTES) {
    const keep = Math.max(0, CHILD_EVENT_FILE_BYTES - Buffer.byteLength(line) - 1);
    writeFileSync(file, boundedChildEvents(readFileSync(file, 'utf8'), keep), { mode: 0o600 });
  }
  appendFileSync(file, `${line}\n`, { mode: 0o600 });
}
