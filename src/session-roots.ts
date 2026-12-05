import { lstat, mkdir, realpath, rm, stat } from 'node:fs/promises';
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

export async function removeSessionRoots(directory: string, slot: SessionSlot): Promise<boolean> {
  if (!SLOT.test(slot)) throw new Error('Invalid session control slot.');
  if (slot === 'primary') return false;
  const sessions = await artifactsDirectory(directory);
  const target = path.join(sessions, `controller-${slot}`);
  const info = await lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (!info) return false;
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new Error('Invalid controller directory.');
  if ((await realpath(target)) !== target) throw new Error('Invalid controller directory.');
  await rm(target, { recursive: true, force: true });
  return true;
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
