import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { AttachmentStore } from './attachment-store.js';
import type { AttachmentArtifact } from './attachment-state.js';
import { decodeImage, imagePayload } from './image-policy.js';
import {
  storedState,
  type ChatBlock,
  type SavedSession,
  type StateData,
  type StoredBlock,
  type StoredChange,
  type StoredImagePayload,
  type StoredSession,
  type StoredState,
  type StoredTextRef,
  type StoredTurn,
  type Turn,
} from './state-schema.js';
import { retentionPolicy } from './storage-policy.js';

export const statePayloadDirectory = 'state-payloads';
const INLINE_STATE_TEXT_BYTES = 32 * 1024;
const INLINE_STATE_IMAGE_BYTES = 32 * 1024;
const STATE_TEXT_CHUNK_BYTES = 2 * 1024 * 1024;

export interface StateSnapshot {
  snapshot: string;
  bytes: number;
  payloadIds: Set<string>;
}

export interface StateSnapshotOptions {
  inlineTextBytes?: number;
}

interface ExternalizeContext {
  payloadIds: Set<string>;
  inlineTextBytes: number;
  textCache: Map<string, Promise<string | StoredTextRef>>;
  imageCache: WeakMap<NonNullable<ChatBlock['image']>, Promise<StoredImagePayload>>;
}

type TextDecoderInput = string | StoredTextRef | null | undefined;

export class StatePayloads {
  private readonly root: string;
  private readonly store: AttachmentStore;
  private committed = new Set<string>();

  constructor(directory: string) {
    this.root = path.join(directory, statePayloadDirectory);
    this.store = new AttachmentStore(this.root);
  }

  async load(source: string): Promise<StateData> {
    const stored = storedState.parse(JSON.parse(source));
    this.committed = this.artifactIds(stored);
    return this.inflate(stored);
  }

  async snapshot(
    base: StateData,
    sessions: SavedSession[],
    options: StateSnapshotOptions = {},
  ): Promise<StateSnapshot> {
    const context: ExternalizeContext = {
      payloadIds: new Set(),
      inlineTextBytes: Math.max(0, options.inlineTextBytes ?? INLINE_STATE_TEXT_BYTES),
      textCache: new Map(),
      imageCache: new WeakMap(),
    };
    const storedSessions = await Promise.all(
      sessions.map((saved) => this.externalizeSession(saved, context)),
    );
    const storedChanges = await Promise.all(
      base.changes.map((current) => this.externalizeChange(current, context)),
    );
    const stored = {
      ...base,
      sessions: storedSessions,
      changes: storedChanges,
    } as StoredState;
    const snapshot = JSON.stringify(stored);
    return { snapshot, bytes: Buffer.byteLength(snapshot), payloadIds: context.payloadIds };
  }

  async prune(referenced: ReadonlySet<string>): Promise<void> {
    this.committed = new Set(referenced);
    let names: string[];
    try {
      names = await readdir(this.root);
    } catch {
      return;
    }
    if (names.length > retentionPolicy.maximumStorageScanFiles) return;
    await Promise.all(
      names
        .filter((name) => !this.committed.has(name))
        .map((name) => rm(path.join(this.root, name), { force: true }).catch(() => {})),
    );
  }

  async discardUncommitted(): Promise<void> {
    let names: string[];
    try {
      names = await readdir(this.root);
    } catch {
      return;
    }
    if (names.length > retentionPolicy.maximumStorageScanFiles) return;
    await Promise.all(
      names
        .filter((name) => !this.committed.has(name))
        .map((name) => rm(path.join(this.root, name), { force: true }).catch(() => {})),
    );
  }

  private artifactIds(stored: StoredState): Set<string> {
    const ids = new Set<string>();
    const addText = (value: StoredTextRef | string | null | undefined) => {
      if (!value || typeof value === 'string') return;
      for (const chunk of value.chunks) ids.add(chunk.id);
    };
    for (const saved of stored.sessions)
      for (const current of saved.turns)
        for (const item of current.blocks)
          if (item.image && 'artifact' in item.image) ids.add(item.image.artifact.id);
    for (const change of stored.changes) {
      addText(change.before);
      addText(change.after);
      addText(change.applied);
      addText(change.suggestion);
      addText(change.intermediate);
      addText(change.destination?.after);
      addText(change.hunkIntent?.before);
      addText(change.hunkIntent?.after);
    }
    return ids;
  }

  private async inflate(stored: StoredState): Promise<StateData> {
    const cache = new Map<string, Promise<Buffer>>();
    const read = (artifact: AttachmentArtifact): Promise<Buffer> => {
      let pending = cache.get(artifact.id);
      if (!pending) {
        pending = this.store.read(artifact);
        cache.set(artifact.id, pending);
      }
      return pending;
    };
    const inflateText = async (value: TextDecoderInput): Promise<string | null | undefined> => {
      if (typeof value === 'string' || value === null || value === undefined) return value;
      const chunks = await Promise.all(value.chunks.map((artifact) => read(artifact)));
      return chunks
        .map((bytes) => new TextDecoder('utf-8', { fatal: true }).decode(bytes))
        .join('');
    };
    const inflateImage = async (image: StoredImagePayload) => {
      if (!('artifact' in image)) return image as NonNullable<ChatBlock['image']>;
      return imagePayload(image.mimeType, await read(image.artifact));
    };
    const sessions = await Promise.all(
      stored.sessions.map((saved) => this.inflateSession(saved, inflateImage)),
    );
    const changes = await Promise.all(
      stored.changes.map((current) => this.inflateChange(current, inflateText)),
    );
    return { ...stored, sessions, changes } as StateData;
  }

  private async inflateSession(
    saved: StoredSession,
    inflateImage: (image: StoredImagePayload) => Promise<NonNullable<ChatBlock['image']>>,
  ): Promise<SavedSession> {
    const turns = await Promise.all(
      saved.turns.map(async (current): Promise<Turn> => {
        const blocks = await Promise.all(
          current.blocks.map(async (item): Promise<ChatBlock> => {
            if (!item.image || !('artifact' in item.image)) return item as unknown as ChatBlock;
            return {
              ...(item as unknown as Omit<ChatBlock, 'image'>),
              image: await inflateImage(item.image),
            };
          }),
        );
        return { ...(current as unknown as Turn), blocks };
      }),
    );
    return { ...(saved as unknown as SavedSession), turns };
  }

  private async inflateChange(
    current: StoredChange,
    inflateText: (value: TextDecoderInput) => Promise<string | null | undefined>,
  ): Promise<StateData['changes'][number]> {
    const result: Record<string, unknown> = { ...current };
    result.before = await inflateText(current.before);
    result.after = await inflateText(current.after);
    if (current.applied !== undefined) result.applied = await inflateText(current.applied);
    if (current.suggestion !== undefined) result.suggestion = await inflateText(current.suggestion);
    if (current.intermediate !== undefined)
      result.intermediate = await inflateText(current.intermediate);
    if (current.destination)
      result.destination = {
        ...current.destination,
        after: await inflateText(current.destination.after),
      };
    if (current.hunkIntent)
      result.hunkIntent = {
        ...current.hunkIntent,
        before: await inflateText(current.hunkIntent.before),
        after: await inflateText(current.hunkIntent.after),
      };
    return result as StateData['changes'][number];
  }

  private externalizeSession(
    saved: SavedSession,
    context: ExternalizeContext,
  ): Promise<StoredSession> {
    return Promise.all(saved.turns.map((turn) => this.externalizeTurn(turn, context))).then(
      (turns) => ({ ...saved, turns }) as StoredSession,
    );
  }

  private async externalizeTurn(current: Turn, context: ExternalizeContext): Promise<StoredTurn> {
    const blocks = await Promise.all(
      current.blocks.map((item) => this.externalizeBlock(item, context)),
    );
    return { ...current, blocks } as StoredTurn;
  }

  private async externalizeBlock(
    item: ChatBlock,
    context: ExternalizeContext,
  ): Promise<StoredBlock> {
    if (!item.image) return item as StoredBlock;
    const image = await this.saveImage(item.image, context);
    if (image === item.image) return item as StoredBlock;
    return { ...item, image } as StoredBlock;
  }

  private async externalizeChange(
    current: StateData['changes'][number],
    context: ExternalizeContext,
  ): Promise<StoredChange> {
    const fields = [
      current.before,
      current.after,
      current.applied,
      current.suggestion,
      current.intermediate,
      current.destination?.after,
      current.hunkIntent?.before,
      current.hunkIntent?.after,
    ];
    const total = fields.reduce<number>(
      (sum, value) => sum + (typeof value === 'string' ? Buffer.byteLength(value, 'utf8') : 0),
      0,
    );
    const inlineTextBytes = total > context.inlineTextBytes ? 0 : context.inlineTextBytes;
    const result: Record<string, unknown> = { ...current };
    result.before = await this.saveNullableText(current.before, context, inlineTextBytes);
    result.after = await this.saveNullableText(current.after, context, inlineTextBytes);
    if (current.applied !== undefined)
      result.applied = await this.saveNullableText(current.applied, context, inlineTextBytes);
    if (current.suggestion !== undefined)
      result.suggestion = await this.saveNullableText(current.suggestion, context, inlineTextBytes);
    if (current.intermediate !== undefined)
      result.intermediate = await this.saveNullableText(
        current.intermediate,
        context,
        inlineTextBytes,
      );
    if (current.destination)
      result.destination = {
        ...current.destination,
        after: await this.saveText(current.destination.after, context, inlineTextBytes),
      };
    if (current.hunkIntent)
      result.hunkIntent = {
        ...current.hunkIntent,
        before: await this.saveText(current.hunkIntent.before, context, inlineTextBytes),
        after: await this.saveText(current.hunkIntent.after, context, inlineTextBytes),
      };
    return result as StoredChange;
  }

  private saveNullableText(
    value: string | null | undefined,
    context: ExternalizeContext,
    inlineTextBytes: number,
  ): Promise<string | StoredTextRef | null | undefined> {
    if (value === null || value === undefined) return Promise.resolve(value);
    return this.saveText(value, context, inlineTextBytes);
  }

  private saveText(
    value: string,
    context: ExternalizeContext,
    inlineTextBytes: number,
  ): Promise<string | StoredTextRef> {
    if (Buffer.byteLength(value, 'utf8') <= inlineTextBytes) return Promise.resolve(value);
    let pending = context.textCache.get(value);
    if (!pending) {
      pending = this.saveTextPayload(value, context);
      context.textCache.set(value, pending);
    }
    return pending;
  }

  private async saveTextPayload(
    value: string,
    context: ExternalizeContext,
  ): Promise<StoredTextRef> {
    const chunks: AttachmentArtifact[] = [];
    for (const chunk of textChunks(value)) {
      const artifact = await this.store.save('text', Buffer.from(chunk, 'utf8'), 'text/plain');
      context.payloadIds.add(artifact.id);
      chunks.push(artifact);
    }
    return { chunks };
  }

  private async saveImage(
    image: NonNullable<ChatBlock['image']>,
    context: ExternalizeContext,
  ): Promise<StoredImagePayload> {
    if (image.data.length <= 4 * Math.ceil(INLINE_STATE_IMAGE_BYTES / 3)) return image;
    let pending = context.imageCache.get(image);
    if (!pending) {
      pending = this.saveImagePayload(image, context);
      context.imageCache.set(image, pending);
    }
    return pending;
  }

  private async saveImagePayload(
    image: NonNullable<ChatBlock['image']>,
    context: ExternalizeContext,
  ): Promise<StoredImagePayload> {
    const bytes = decodeImage(image);
    if (bytes.byteLength <= INLINE_STATE_IMAGE_BYTES) return image;
    const artifact = await this.store.save('image', bytes, image.mimeType);
    context.payloadIds.add(artifact.id);
    return { mimeType: image.mimeType, artifact };
  }
}

function textChunks(text: string, maxBytes = STATE_TEXT_CHUNK_BYTES): string[] {
  const bytes = Buffer.from(text, 'utf8');
  const chunks: string[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    let end = Math.min(offset + maxBytes, bytes.length);
    while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end -= 1;
    chunks.push(bytes.subarray(offset, end).toString('utf8'));
    offset = end;
  }
  return chunks;
}
