import { constants } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { MAX_IMAGE_BYTES, MAX_TEXT_BYTES } from './attachment-policy.js';
import type { AttachmentArtifact } from './attachment-state.js';

const artifactId = /^[a-f0-9]{64}\.(?:txt|png|jpg|webp)$/;

function extensionFor(mimeType: string): string {
  return (
    {
      'text/plain': 'txt',
      'image/png': 'png',
      'image/jpeg': 'jpg',
      'image/webp': 'webp',
    }[mimeType] ?? ''
  );
}

function limit(kind: AttachmentArtifact['kind']): number {
  return kind === 'image' ? MAX_IMAGE_BYTES : MAX_TEXT_BYTES;
}

async function readRegular(target: string, size: number): Promise<Buffer> {
  const handle = await open(
    target,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error('Attachment artifact is not a regular file.');
    if (info.size !== size)
      throw new Error('Attachment artifact size does not match its reference.');
    const buffer = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const { bytesRead } = await handle.read(buffer, offset, size - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== size) throw new Error('Attachment artifact changed while reading.');
    return buffer;
  } finally {
    await handle.close();
  }
}

async function existingMatches(target: string, bytes: Uint8Array): Promise<boolean> {
  let info;
  try {
    info = await lstat(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
  if (!info.isFile() || info.isSymbolicLink())
    throw new Error('Attachment artifact path is not a private regular file.');
  if (info.size !== bytes.byteLength) return false;
  try {
    return (await readRegular(target, bytes.byteLength)).equals(bytes);
  } catch (error) {
    if ((error as Error).message === 'Attachment artifact is not a regular file.') throw error;
    return false;
  }
}

export class AttachmentStore {
  constructor(private readonly root: string) {}

  async save(
    kind: AttachmentArtifact['kind'],
    bytes: Uint8Array,
    mimeType: string,
  ): Promise<AttachmentArtifact> {
    const extension = extensionFor(mimeType);
    if (!extension) throw new Error(`Unsupported attachment MIME type: ${mimeType}`);
    if (!bytes.byteLength || bytes.byteLength > limit(kind))
      throw new Error(
        kind === 'image'
          ? 'Image attachment exceeds the 20 MiB input limit.'
          : 'Text attachment exceeds the 5 MiB input limit.',
      );
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const id = `${createHash('sha256').update(bytes).digest('hex')}.${extension}`;
    const target = path.join(this.root, id);
    const artifact = { id, kind, mimeType, bytes: bytes.byteLength };
    if (await existingMatches(target, bytes)) return artifact;
    const temporary = path.join(this.root, `.${randomUUID()}.tmp`);
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } catch (error) {
      await handle.close().catch(() => {});
      await unlink(temporary).catch(() => {});
      throw error;
    }
    await handle.close();
    try {
      await rename(temporary, target);
    } catch (error) {
      await unlink(temporary).catch(() => {});
      throw error;
    }
    return artifact;
  }

  async read(artifact: AttachmentArtifact): Promise<Buffer> {
    if (!artifactId.test(artifact.id)) throw new Error('Attachment artifact reference is invalid.');
    if (
      !Number.isSafeInteger(artifact.bytes) ||
      artifact.bytes <= 0 ||
      artifact.bytes > limit(artifact.kind)
    )
      throw new Error('Attachment artifact metadata is invalid.');
    const target = path.join(this.root, artifact.id);
    let bytes: Buffer;
    try {
      bytes = await readRegular(target, artifact.bytes);
    } catch (error) {
      throw new Error('Attachment artifact is missing, unreadable or invalid.', { cause: error });
    }
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (!artifact.id.startsWith(`${digest}.`))
      throw new Error('Attachment artifact content does not match its reference.');
    return bytes;
  }
}
