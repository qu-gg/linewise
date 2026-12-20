import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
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
    try {
      await readFile(target);
    } catch {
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
    }
    return { id, kind, mimeType, bytes: bytes.byteLength };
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
    const bytes = await readFile(target);
    if (bytes.byteLength !== artifact.bytes)
      throw new Error('Attachment artifact size does not match its reference.');
    return bytes;
  }
}
