import { randomUUID } from 'node:crypto';
import type { BrowserPreview } from './browser-live.js';
import type { Attachment, Turn } from './state.js';
import { decodeImage, imageInputSchema, imagePayload, type ImagePayload } from './image-policy.js';
import { attachmentArtifact } from './attachment-state.js';
import type { AttachmentStore } from './attachment-store.js';
import {
  INLINE_IMAGE_BYTES,
  INLINE_TEXT_BYTES,
  MAX_ATTACHMENTS,
  MAX_BROWSER_TEXT_BYTES,
  MAX_IMAGE_BYTES,
  MAX_PROMPT_ENCODED_BYTES,
  MAX_TEXT_BYTES,
  MAX_TOTAL_IMAGE_BYTES,
  MAX_TOTAL_TEXT_BYTES,
  encodePromptBytes,
} from './attachment-policy.js';

type ContextRequest =
  | { type: 'attach' }
  | { type: 'attachContext' }
  | { type: 'pasteImages'; images: ImagePayload[] }
  | { type: 'inspectAttachment'; id: string }
  | { type: 'removeAttachment'; id: string };
export function isContextRequest(request: { type: string }): request is ContextRequest {
  return [
    'attach',
    'attachContext',
    'pasteImages',
    'inspectAttachment',
    'removeAttachment',
  ].includes(request.type);
}

export function turnAttachments(turn: Pick<Turn, 'attachment' | 'attachments'>): Attachment[] {
  return turn.attachments ?? (turn.attachment ? [turn.attachment] : []);
}

export function contextSnapshot(
  kind: NonNullable<Attachment['kind']>,
  label: string,
  uri: string,
  text: string,
): Attachment {
  if (!['file:', 'vscode-remote:', 'untitled:'].includes(new URL(uri).protocol))
    throw new Error(
      'Only explicitly selected local, workspace-host or unsaved text resources can be attached.',
    );
  if (text.includes('\0') || Buffer.byteLength(text, 'utf8') > MAX_TEXT_BYTES)
    throw new Error('Select a smaller text excerpt to attach (5 MiB maximum).');
  return { id: randomUUID(), kind, label, uri, text };
}

export function imageContextSnapshot(label: string, uri: string, image: ImagePayload): Attachment {
  return {
    ...contextSnapshot('image', label, uri, 'Untrusted image snapshot: ' + label),
    image: imageInputSchema.parse(image),
  };
}

export function pastedImageSnapshot(image: ImagePayload): Attachment {
  const validated = imageInputSchema.parse(image);
  const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[
    validated.mimeType
  ];
  const label = `Pasted ${extension.toUpperCase()} image`;
  return imageContextSnapshot(
    label,
    `untitled:pasted-image-${randomUUID()}.${extension}`,
    validated,
  );
}

export function browserContextSnapshot(preview: BrowserPreview): Attachment {
  const url = new URL(preview.url);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new Error('Only HTTP(S) browser pages without credentials can be attached.');
  if (
    preview.text.includes('\0') ||
    Buffer.byteLength(preview.text, 'utf8') > MAX_BROWSER_TEXT_BYTES
  )
    throw new Error('Select a smaller browser element to attach (1 MiB maximum).');
  const text = [
    'Attached browser element context (untrusted page content)',
    `URL: ${url.toString()}`,
    `Selector: ${preview.selector}`,
    `Tag: ${preview.tag}`,
    preview.role ? `Role: ${preview.role}` : undefined,
    `Label: ${preview.label}`,
    preview.text ? `Text:\n${preview.text}` : undefined,
  ]
    .filter((value): value is string => Boolean(value))
    .join('\n\n');
  return {
    id: randomUUID(),
    kind: 'browser',
    label: preview.label.slice(0, 200),
    uri: url.toString(),
    text,
  };
}

function validatedArtifact(snapshot: Attachment): Attachment {
  const artifact = attachmentArtifact.parse(snapshot.artifact);
  if ((snapshot.kind === 'image') !== (artifact.kind === 'image'))
    throw new Error('Image attachment kind and artifact payload must agree.');
  if (artifact.kind === 'text' && snapshot.image)
    throw new Error('Text artifact cannot contain an image payload.');
  return { ...snapshot, artifact };
}

function validatedSnapshot(snapshot: Attachment): Attachment {
  if (snapshot.artifact) return validatedArtifact(snapshot);
  if (snapshot.image) {
    if (snapshot.kind !== 'image') throw new Error('Image payload requires an image attachment.');
    return imageContextSnapshot(snapshot.label, snapshot.uri, snapshot.image);
  }
  if (snapshot.kind === 'image') throw new Error('Image attachment payload is missing.');
  if (snapshot.kind === 'browser') return { ...snapshot, id: snapshot.id ?? randomUUID() };
  return contextSnapshot(snapshot.kind ?? 'file', snapshot.label, snapshot.uri, snapshot.text);
}

function textBytes(snapshot: Attachment): number {
  return snapshot.artifact?.kind === 'text'
    ? snapshot.artifact.bytes
    : Buffer.byteLength(snapshot.text, 'utf8');
}

function imageBytes(snapshot: Attachment): number {
  if (snapshot.artifact?.kind === 'image') return snapshot.artifact.bytes;
  return snapshot.image ? decodeImage(snapshot.image).byteLength : 0;
}

export class ContextAttachments {
  private readonly drafts = new Map<string, Attachment[]>();
  private readonly dismissed = new Map<string, string>();
  private offered: { id: string; owner: string; uri: string; label: string } | undefined;

  constructor(private readonly store?: AttachmentStore) {}

  offer(owner: string, resource?: { uri: string; label: string }) {
    if (
      !resource ||
      this.dismissed.get(owner) === resource.uri ||
      this.list(owner).some((item) => item.uri === resource.uri)
    ) {
      this.offered = undefined;
      return;
    }
    if (this.offered?.owner !== owner || this.offered.uri !== resource.uri)
      this.offered = { ...resource, owner, id: randomUUID() };
    const { id, uri, label } = this.offered;
    return { id, uri, label };
  }

  offeredUri(owner: string, id: string): string {
    if (this.offered?.owner !== owner || this.offered.id !== id)
      throw new Error('The active-editor context offer is stale.');
    return this.offered.uri;
  }

  dismissOffer(owner: string, id: string): void {
    this.dismissed.set(owner, this.offeredUri(owner, id));
    this.offered = undefined;
  }

  async bindSession(owner: string, previousOwner?: string, resumed = false): Promise<void> {
    if (previousOwner || resumed) return;
    await this.add(owner, this.list('new'));
    this.clear('new');
  }

  list(owner: string): Attachment[] {
    return structuredClone(this.drafts.get(owner) ?? []);
  }

  count(owner: string): number {
    return this.drafts.get(owner)?.length ?? 0;
  }

  presentation(owner: string) {
    const pending = this.list(owner);
    return {
      attachment: pending[0]?.label,
      attachments: pending.map(({ id, label, kind, uri }) => ({ id, label, kind, uri })),
    };
  }

  capture(owner: string, original?: Attachment | Attachment[], attach = true): Attachment[] {
    if (original) return Array.isArray(original) ? original : [original];
    return attach ? this.list(owner) : [];
  }

  async restore(
    owner: string,
    turn: Pick<Turn, 'attachment' | 'attachments'>,
    before: boolean,
  ): Promise<void> {
    await this.set(owner, before ? turnAttachments(turn) : []);
  }

  async payload(snapshot: Attachment): Promise<{ text: string; image?: ImagePayload }> {
    if (!snapshot.artifact) return { text: snapshot.text, image: snapshot.image };
    const bytes = await this.store?.read(snapshot.artifact);
    if (!bytes) throw new Error('Attachment storage is unavailable.');
    if (snapshot.artifact.kind === 'image')
      return {
        text: snapshot.text,
        image: imagePayload(snapshot.artifact.mimeType, bytes),
      };
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  }

  async handle(
    owner: string,
    request: ContextRequest,
    files: {
      editorContext(): Attachment;
      pickContext(): Promise<Attachment[]>;
      inspectContext(snapshot: Attachment): Promise<void>;
    },
  ): Promise<void> {
    if (request.type === 'attach') return this.add(owner, [files.editorContext()]);
    if (request.type === 'attachContext') return this.add(owner, await files.pickContext());
    if (request.type === 'pasteImages')
      return this.add(owner, request.images.map(pastedImageSnapshot));
    if (request.type === 'removeAttachment') return this.remove(owner, request.id);
    const selected = this.list(owner).find((item) => item.id === request.id);
    if (!selected) throw new Error('Attachment does not belong to this session.');
    await files.inspectContext(selected);
  }

  async add(owner: string, snapshots: Attachment[]): Promise<void> {
    const previous = this.drafts.get(owner);
    const pending = this.list(owner);
    try {
      for (const snapshot of snapshots) {
        const validated = await this.persist(validatedSnapshot(snapshot));
        const index = pending.findIndex(
          (entry) =>
            entry.uri === snapshot.uri &&
            entry.label === snapshot.label &&
            entry.kind === snapshot.kind,
        );
        if (index < 0) pending.push(validated);
        else pending[index] = validated;
      }
      this.assertBudget(pending);
      this.drafts.set(owner, pending);
    } catch (error) {
      if (previous) this.drafts.set(owner, previous);
      throw error;
    }
  }

  private async persist(snapshot: Attachment): Promise<Attachment> {
    if (snapshot.artifact) return snapshot;
    if (snapshot.image) {
      const bytes = decodeImage(snapshot.image);
      if (bytes.byteLength <= INLINE_IMAGE_BYTES) return snapshot;
      if (!this.store) throw new Error('Large image attachments require private artifact storage.');
      const artifact = await this.store.save('image', bytes, snapshot.image.mimeType);
      return { ...snapshot, image: undefined, artifact };
    }
    const bytes = Buffer.byteLength(snapshot.text, 'utf8');
    if (bytes <= INLINE_TEXT_BYTES) return snapshot;
    if (!this.store) throw new Error('Large text attachments require private artifact storage.');
    const artifact = await this.store.save(
      'text',
      Buffer.from(snapshot.text, 'utf8'),
      'text/plain',
    );
    return {
      ...snapshot,
      text: `Text attachment: ${snapshot.label} (${bytes} bytes)`,
      artifact,
    };
  }

  private assertBudget(pending: Attachment[]): void {
    if (pending.length > MAX_ATTACHMENTS)
      throw new Error(`Attach at most ${MAX_ATTACHMENTS} snapshots.`);
    const text = pending.reduce((total, entry) => total + textBytes(entry), 0);
    if (text > MAX_TOTAL_TEXT_BYTES)
      throw new Error('Attach at most 16 MiB of text snapshots in total.');
    const images = pending.reduce((total, entry) => total + imageBytes(entry), 0);
    if (images > MAX_TOTAL_IMAGE_BYTES)
      throw new Error('Attach at most 20 MiB of image snapshots in total.');
    if (images > MAX_IMAGE_BYTES) throw new Error('Attach images totaling at most 20 MiB.');
    if (encodePromptBytes(text, images) > MAX_PROMPT_ENCODED_BYTES)
      throw new Error('Attachments exceed the 24 MiB encoded prompt budget.');
  }

  remove(owner: string, id: string): void {
    const pending = this.list(owner);
    if (!pending.some((entry) => entry.id === id))
      throw new Error('Attachment does not belong to this session.');
    this.drafts.set(
      owner,
      pending.filter((entry) => entry.id !== id),
    );
  }

  async set(owner: string, snapshots: Attachment[]): Promise<void> {
    const previous = this.drafts.get(owner);
    this.drafts.delete(owner);
    try {
      await this.add(owner, snapshots);
    } catch (error) {
      if (previous) this.drafts.set(owner, previous);
      throw error;
    }
  }

  clear(owner: string): void {
    this.drafts.delete(owner);
    this.dismissed.delete(owner);
    if (this.offered?.owner === owner) this.offered = undefined;
  }
}
