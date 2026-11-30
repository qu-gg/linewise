import { randomUUID } from 'node:crypto';
import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  assertHostUri,
  describeStorageHost,
  hostLabel,
  hostStorageKey,
  type HostIdentity,
  type HostUriLike,
} from './host-identity.js';

const markerName = 'host.json';
const stateName = 'state.json';

interface HostMarker {
  version: 1;
  host: string;
}

function markerSource(identity: HostIdentity): string {
  return JSON.stringify({ version: 1, host: hostStorageKey(identity) } satisfies HostMarker);
}

function parseMarker(source: string): HostMarker {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    throw new Error('OMP storage host marker is invalid; files were not changed.');
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    (parsed as HostMarker).version !== 1 ||
    typeof (parsed as HostMarker).host !== 'string'
  )
    throw new Error('OMP storage host marker is invalid; files were not changed.');
  return parsed as HostMarker;
}

async function writeMarker(directory: string, identity: HostIdentity): Promise<void> {
  const temporary = path.join(directory, `host-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, markerSource(identity), { mode: 0o600, flag: 'wx' });
    await rename(temporary, path.join(directory, markerName));
  } finally {
    await rm(temporary, { force: true });
  }
}

async function exists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

export interface StorageUriLike extends HostUriLike {
  readonly fsPath?: string;
}

export function hostStorageDirectory(
  identity: HostIdentity,
  storage: StorageUriLike | undefined,
  globalStorage: StorageUriLike | undefined,
): string {
  const selected = storage ?? globalStorage;
  if (!selected)
    throw new Error(`The ${hostLabel(identity)} workspace host has no OMP storage directory.`);
  assertHostUri(identity, selected, 'extension storage directory', 'storage');
  const directory = selected.fsPath ?? selected.path;
  if (!directory || !path.isAbsolute(directory))
    throw new Error(`The ${hostLabel(identity)} extension storage directory is invalid.`);
  return directory;
}

/**
 * Bind a storage directory to one execution host before loading state. A
 * directory created by another host is never reinterpreted. Existing local
 * state predates the marker and is adopted as local; unmarked remote state is
 * ambiguous and refused.
 */
export async function assertHostStorage(directory: string, identity: HostIdentity): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, markerName);
  let source: string | undefined;
  try {
    source = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (source === undefined) {
    if (identity.kind === 'remote' && (await exists(path.join(directory, stateName))))
      throw new Error(
        `Unidentified OMP state exists on ${hostLabel(identity)}; move it into a host-scoped storage directory before reconnecting.`,
      );
    await writeMarker(directory, identity);
    return;
  }
  const marker = parseMarker(source);
  if (marker.host !== hostStorageKey(identity))
    throw new Error(
      `OMP state belongs to ${describeStorageHost(marker.host)} and cannot be opened on ${hostLabel(identity)}.`,
    );
}
