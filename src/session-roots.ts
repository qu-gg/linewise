import { mkdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

export type SessionSlot = string;

const SLOT = /^(?:primary|secondary|session-[1-9]\d*)$/;

export interface SessionRoots {
  sessions: string;
  control: string;
  config: string;
}

export async function artifactsDirectory(directory: string): Promise<string> {
  const native = path.join(directory, 'omp-sessions');
  await mkdir(native, { recursive: true, mode: 0o700 });
  return realpath(native);
}

export async function sessionRoots(directory: string, slot: SessionSlot): Promise<SessionRoots> {
  if (!SLOT.test(slot)) throw new Error('Invalid session control slot.');
  const sessions = await artifactsDirectory(directory);
  if (slot === 'primary') return { sessions, control: sessions, config: directory };
  const control = path.join(sessions, `controller-${slot}`);
  await mkdir(control, { recursive: true, mode: 0o700 });
  return { sessions, control: await realpath(control), config: control };
}

export async function existingSessionFile(
  directory: string,
  file: string,
): Promise<string | undefined> {
  for (const candidate of new Set([file, path.basename(file)])) {
    try {
      await stat(path.join(directory, candidate));
      return candidate;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return undefined;
}
