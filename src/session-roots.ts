import { mkdir, realpath } from 'node:fs/promises';
import path from 'node:path';

export type SessionSlot = 'primary' | 'secondary';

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
  const sessions = await artifactsDirectory(directory);
  if (slot === 'primary') return { sessions, control: sessions, config: directory };
  const control = path.join(sessions, 'controller-secondary');
  await mkdir(control, { recursive: true, mode: 0o700 });
  return { sessions, control: await realpath(control), config: control };
}
