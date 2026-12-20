import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { childEntry } from './child-registry.js';
import { questionAnswers } from './questions.js';
import { historySnapshotSchema, type HistorySnapshot } from './history.js';
import { retentionPolicy } from './storage-policy.js';
import { imageInputSchema, imageSchema } from './image-policy.js';
import { attachment } from './attachment-state.js';
import { approvalGrants, permissionMode } from './terminal-policy.js';
import { usageSchema, type Usage } from './usage-schema.js';
import { recordChunkMetrics, streamMetrics } from './stream-metrics.js';
import { protections, protectionSummary } from './session-protection.js';
export type { Attachment, AttachmentArtifact } from './attachment-state.js';
const recentTurns = 32;
const transcriptDirectory = 'transcripts';
const transcriptName = /^[a-f0-9]{32}\.json$/;
const block = z.object({
  id: z.string(),
  kind: z.enum(['text', 'thought', 'tool', 'plan', 'image', 'compaction']),
  text: z.string(),
  title: z.string().optional(),
  status: z.string().optional(),
  input: z.string().optional(),
  toolKind: z.string().optional(),
  toolName: z.string().max(100).optional(),
  command: z.string().optional(),
  receivedAt: z.number().finite().nonnegative().optional(),
  model: z.string().optional(),
  image: imageSchema.optional(),
  note: z.string().max(300).optional(),
  entries: z
    .array(
      z.object({
        content: z.string().max(2048),
        status: z.enum(['pending', 'in_progress', 'completed']),
      }),
    )
    .max(100)
    .optional(),
});
const turn = z.object({
  id: z.string(),
  prompt: z.string(),
  status: z.enum(['running', 'completed', 'cancelled', 'failed']),
  startedAt: z.number(),
  endedAt: z.number().optional(),
  revision: z.number().int().nonnegative().optional(),
  blocks: z.array(block),
  children: z.array(childEntry).max(8).optional(),
  attachment: attachment.optional(),
  attachments: z.array(attachment).max(8).optional(),
  history: z
    .object({
      sessionId: z.string(),
      promptEntryId: z.string(),
      afterEntryId: z.string().nullable(),
    })
    .optional(),
  stream: streamMetrics.optional(),
});
export const sessionTitle = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((value) => !/[\p{Cc}\p{Cf}]/u.test(value));
const session = z.object({
  id: z.string(),
  root: z.string(),
  label: z.string(),
  title: sessionTitle.optional(),
  archivedAt: z.number().finite().nonnegative().optional(),
  pinnedAt: z.number().finite().nonnegative().optional(),
  turns: z.array(turn),
  turnCount: z.number().int().nonnegative().optional(),
  lastActivityAt: z.number().finite().nonnegative().optional(),
  transcript: z
    .object({
      file: z.string().regex(transcriptName),
      turns: z.number().int().nonnegative(),
      bytes: z.number().int().nonnegative(),
    })
    .strict()
    .optional(),
  usage: usageSchema.optional(),
  sessionFile: z
    .string()
    .regex(/^[\w.-]+\.jsonl$/)
    .optional(),
  handoff: z
    .object({
      fromSessionId: z.string().min(1).max(128),
      fromLabel: z.string().max(200),
      at: z.number().finite().nonnegative(),
      summaryBytes: z.number().int().nonnegative(),
    })
    .strict()
    .optional(),
  historyTransition: z
    .object({
      before: historySnapshotSchema,
      entryId: z.string(),
      keepTurns: z.number().int().nonnegative(),
      archiveId: z.string(),
    })
    .optional(),
});
const hunkIdentity = z.object({ id: z.string(), signature: z.string() });
const change = z.object({
  id: z.string(),
  sessionId: z.string(),
  path: z.string(),
  before: z.string().nullable(),
  after: z.string().nullable(),
  applied: z.string().nullable().optional(),
  suggestion: z.string().nullable().optional(),
  state: z.enum(['applying', 'pending', 'conflict']),
  updatedAt: z.number(),
  revision: z.number().int().nonnegative().optional(),
  destination: z.object({ path: z.string(), before: z.null(), after: z.string() }).optional(),
  intermediate: z.string().nullable().optional(),
  resolving: z.boolean().optional(),
  incomplete: z.boolean().optional(),
  hunkIds: z.array(hunkIdentity).optional(),
  hunkIntent: z
    .object({ before: z.string(), after: z.string(), hunkIds: z.array(hunkIdentity) })
    .optional(),
  operations: z
    .array(
      z.object({
        kind: z.enum(['create', 'edit', 'delete', 'rename']),
        at: z.number(),
        added: z.number().int().nonnegative().optional(),
        removed: z.number().int().nonnegative().optional(),
        turnId: z.string().optional(),
        toolCallId: z.string().optional(),
        tool: z.enum(['write', 'edit', 'rename', 'code_action', 'notebook_edit']).optional(),
      }),
    )
    .max(256)
    .optional(),
});
const state = z.object({
  version: z.literal(1),
  sessions: z.array(session),
  changes: z.array(change),
  activeSessionId: z.string().optional(),
  lastModel: z.string().max(300).optional(),
  archivePolicyStartedAt: z.number().finite().nonnegative().optional(),
});
export type ChatBlock = z.infer<typeof block>;
export type Turn = z.infer<typeof turn>;
export type SavedSession = z.infer<typeof session>;
export function sessionTurnCount(saved: SavedSession | undefined): number {
  return Math.max(saved?.turns.length ?? 0, saved?.turnCount ?? 0);
}

export function sessionActivityAt(saved: SavedSession): number | undefined {
  let latest = saved.lastActivityAt;
  if (saved.handoff && (latest === undefined || saved.handoff.at > latest))
    latest = saved.handoff.at;
  for (const current of saved.turns) {
    const at = current.endedAt ?? current.startedAt;
    if (latest === undefined || at > latest) latest = at;
  }
  return latest;
}

function transcriptNameFor(id: string): string {
  return `${createHash('sha256').update(id).digest('hex').slice(0, 32)}.json`;
}

export function bindTurnHistory(
  current: Turn,
  before: HistorySnapshot,
  after: HistorySnapshot,
): void {
  if (before.sessionId !== after.sessionId) return;
  const known = new Set(before.entries.map((entry) => entry.id));
  const added = after.entries.filter((entry) => entry.role === 'user' && !known.has(entry.id));
  if (added.length === 1) {
    current.history = {
      sessionId: after.sessionId,
      promptEntryId: added[0]!.id,
      afterEntryId: after.leafId,
    };
    current.revision = (current.revision ?? 0) + 1;
  }
}
export function cloneSession(
  source: SavedSession,
  id: string,
  snapshot: HistorySnapshot,
  count: number,
  label: string,
): SavedSession {
  const cloned: SavedSession = {
    ...structuredClone(source),
    id,
    label,
    title: undefined,
    archivedAt: undefined,
    pinnedAt: undefined,
    sessionFile: snapshot.fileName,
    turns: structuredClone(source.turns.slice(0, count)),
    historyTransition: undefined,
  };
  const available = new Set(snapshot.entries.map((entry) => entry.id));
  for (const current of cloned.turns) {
    if (current.history && available.has(current.history.promptEntryId))
      current.history.sessionId = snapshot.sessionId;
    else delete current.history;
  }
  if (cloned.usage) cloned.usage.stale = true;
  return cloned;
}
function historyPrefix(
  before: HistorySnapshot['entries'],
  after: HistorySnapshot['entries'],
): boolean {
  return before.every((entry, index) => {
    const current = after[index];
    return (
      current?.id === entry.id &&
      current.parentId === entry.parentId &&
      current.type === entry.type &&
      current.role === entry.role
    );
  });
}
function historyBookkeeping(entries: HistorySnapshot['entries'], offset: number): boolean {
  return entries
    .slice(offset)
    .every(
      (entry, index) =>
        !entry.role &&
        ['custom', 'model_change', 'thinking_level_change'].includes(entry.type) &&
        entry.parentId === (entries[offset + index - 1]?.id ?? null),
    );
}
function verifyRetainedHistory(
  before: HistorySnapshot['entries'],
  after: HistorySnapshot['entries'],
  count: number,
) {
  const abandoned = new Set(before.slice(count).map((entry) => entry.id));
  if (
    !historyPrefix(before.slice(0, count), after) ||
    after.some((entry) => abandoned.has(entry.id)) ||
    !historyBookkeeping(after, count)
  )
    throw new Error(
      'History recovery is ambiguous. Select the archived session; files and reviews are unchanged.',
    );
}
export function reconcileHistory(
  session: SavedSession,
  snapshot: HistorySnapshot,
): 'unchanged' | 'rewound' {
  const transition = session.historyTransition;
  if (!transition || transition.before.sessionId !== snapshot.sessionId)
    throw new Error('Cannot reconcile this history transition. Select its archived session.');
  const before = transition.before.entries.map((entry) => entry.id);
  const target = transition.before.entries.findIndex((entry) => entry.id === transition.entryId);
  if (target < 0 || transition.keepTurns > session.turns.length)
    throw new Error('Invalid saved history boundary. Select its archived session.');
  if (
    historyPrefix(transition.before.entries, snapshot.entries) &&
    historyBookkeeping(snapshot.entries, before.length)
  ) {
    delete session.historyTransition;
    return 'unchanged';
  }
  const retained = before.slice(
    0,
    target + (transition.before.entries[target]!.role === 'user' ? 0 : 1),
  );
  verifyRetainedHistory(transition.before.entries, snapshot.entries, retained.length);
  session.turns.splice(transition.keepTurns);
  if (session.usage) session.usage.stale = true;
  delete session.historyTransition;
  return 'rewound';
}
export function parseUsage(update: {
  used: number;
  size: number;
  cost?: unknown;
}): Usage | undefined {
  const parsed = usageSchema.safeParse({ ...update, cost: update.cost ?? undefined });
  return parsed.success ? parsed.data : undefined;
}

export function appendChunk(
  current: Turn,
  kind: 'text' | 'thought',
  text: string,
  messageId?: string,
  metadata: Pick<ChatBlock, 'receivedAt' | 'model'> = {},
): void {
  const last = current.blocks.at(-1);
  const id = messageId ? `${kind}:${messageId}` : undefined;
  let chunk = id
    ? current.blocks.find((candidate) => candidate.id === id)
    : last?.kind === kind
      ? last
      : undefined;
  if (!chunk) {
    chunk = {
      id: id ?? `${kind}:${randomUUID()}`,
      kind,
      text: '',
      ...metadata,
      receivedAt: metadata.receivedAt ?? Date.now(),
    };
    current.blocks.push(chunk);
  }
  chunk.text = (chunk.text + text).slice(0, 256_000);
  current.revision = (current.revision ?? 0) + 1;
  recordChunkMetrics(current, kind, text, metadata.receivedAt);
}
export const webviewMessage = z.discriminatedUnion('type', [
  z
    .object({
      v: z.literal(1),
      type: z.literal('approval'),
      id: z.string().uuid(),
      decision: z.enum(['allow', 'skip']),
      grant: z.enum(approvalGrants).optional(),
    })
    .strict(),
  z
    .object({
      v: z.literal(1),
      type: z.literal('approvalSettings'),
      id: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      v: z.literal(1),
      type: z.literal('permissions'),
      mode: permissionMode,
      confirmed: z.boolean().optional(),
    })
    .strict(),
  z.object({ v: z.literal(1), type: z.literal('permissionSettings') }).strict(),
  z.object({ v: z.literal(1), type: z.literal('dictationToggle') }).strict(),
  z
    .object({
      v: z.literal(1),
      type: z.literal('pasteImages'),
      images: z.array(imageInputSchema).min(1).max(8),
    })
    .strict(),
  z.object({
    v: z.literal(1),
    type: z.enum([
      'ready',
      'connect',
      'disconnect',
      'new',
      'sessions',
      'cancel',
      'attach',
      'attachContext',
      'output',
      'openFolder',
      'compact',
      'inspectContext',
      'terminals',
      'clearQueue',
      'resumeQueue',
      'keepAll',
      'discardAll',
      'showBrowser',
      'memories',
      'loadOlder',
    ]),
    sessionId: z.string().min(1).max(200).optional(),
  }),
  z
    .object({
      v: z.literal(1),
      type: z.literal('openImage'),
      id: z.string().min(1).max(200),
    })
    .strict(),
  z.object({
    v: z.literal(1),
    type: z.enum(['prompt', 'queuePrompt']),
    text: z.string().trim().min(1).max(128_000),
    sessionId: z.string().min(1).max(200).optional(),
  }),
  z
    .object({
      v: z.literal(1),
      type: z.literal('editPrompt'),
      id: z.string().min(1).max(100),
      text: z.string().trim().min(1).max(128_000),
    })
    .strict(),
  z
    .object({
      v: z.literal(1),
      type: z.literal('forkTurn'),
      id: z.string().min(1).max(100),
      boundary: z.enum(['before', 'after']),
    })
    .strict(),
  z
    .object({
      v: z.literal(1),
      type: z.literal('retryTurn'),
      id: z.string().min(1).max(100),
    })
    .strict(),
  z.object({
    v: z.literal(1),
    type: z.enum([
      'review',
      'keep',
      'discard',
      'copyTool',
      'inspectAttachment',
      'removeAttachment',
      'attachOffer',
      'dismissOffer',
      'removeQueued',
      'openSession',
      'resumeSession',
      'archiveSession',
      'restoreSession',
      'keepSession',
      'unkeepSession',
      'removeSession',
    ]),
    id: z.string().min(1).max(100),
    text: z.string().max(1_048_576).optional(),
    sessionId: z.string().min(1).max(200).optional(),
  }),
  z
    .object({
      v: z.literal(1),
      type: z.enum(['hunkReview', 'hunkKeep', 'hunkDiscard']),
      id: z.string().min(1).max(100),
      hunkId: z.string().min(1).max(100),
    })
    .strict(),
  z.object({
    v: z.literal(1),
    type: z.literal('config'),
    id: z.enum(['model', 'thinking']),
    value: z.string().min(1).max(300),
  }),
  z.object({ v: z.literal(1), type: z.literal('contextLimit'), tokens: z.number().int() }).strict(),
  z.object({ v: z.literal(1), type: z.literal('modelCatalog') }).strict(),
  z
    .object({
      v: z.literal(1),
      type: z.literal('perfFrame'),
      frameMs: z.number().finite().nonnegative(),
    })
    .strict(),
  z
    .object({
      v: z.literal(1),
      type: z.literal('modelRoute'),
      value: z.union([z.literal('auto'), z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/)]),
    })
    .strict(),
  z
    .object({
      v: z.literal(1),
      type: z.literal('questionAnswer'),
      id: z.string().min(1).max(100),
      answers: questionAnswers,
    })
    .strict(),
  z
    .object({ v: z.literal(1), type: z.literal('questionCancel'), id: z.string().min(1).max(100) })
    .strict(),
  z
    .object({
      v: z.literal(1),
      type: z.literal('renameSession'),
      id: z.string().min(1).max(100),
      title: sessionTitle,
    })
    .strict(),
  z.object({ v: z.literal(1), type: z.literal('refreshSessions') }).strict(),
  z.object({ v: z.literal(1), type: z.literal('focus'), focused: z.boolean() }).strict(),
  z.object({ v: z.literal(1), type: z.literal('link'), href: z.string().max(4096) }),
]);

export class StateStore {
  data: z.infer<typeof state> = { version: 1, sessions: [], changes: [] };
  private queue: Promise<void> = Promise.resolve();
  private persistedBytes = 0;
  private readonly transcripts: string;
  private readonly transcriptSignatures = new Map<string, string>();
  private readonly hydratedSessions = new Set<string>();
  private readonly windows = new Map<string, number>();

  constructor(
    readonly directory: string,
    private readonly maximumBytes: number = retentionPolicy.maximumStateBytes,
    private readonly onPersist?: (ms: number, bytes: number) => void,
    private readonly liveSessions: () => readonly string[] = () => [],
  ) {
    this.transcripts = path.join(directory, transcriptDirectory);
  }

  async load(): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    try {
      const source = await readFile(path.join(this.directory, 'state.json'), 'utf8');
      this.data = state.parse(JSON.parse(source));
      this.data.archivePolicyStartedAt ??= Date.now();
      this.persistedBytes = Buffer.byteLength(source);
      this.hydratedSessions.clear();
      const active = this.data.sessions.find((saved) => saved.id === this.data.activeSessionId);
      await this.hydrate(active);
      for (const saved of this.data.sessions) {
        for (const current of saved.turns)
          if (current.status === 'running') current.status = 'cancelled';
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw new Error(
          'OMP state could not be loaded. Existing review snapshots have not been overwritten.',
          { cause: error },
        );
      this.data.archivePolicyStartedAt ??= Date.now();
    }
  }
  /** Load the full transcript for a session whose older turns are paged to disk. */
  async hydrate(saved: SavedSession | undefined): Promise<void> {
    if (!saved?.transcript) return;
    const expected = Math.max(saved.transcript.turns, saved.turnCount ?? 0);
    if (saved.turns.length >= expected) return;
    const pointer = saved.transcript;
    if (!transcriptName.test(pointer.file))
      throw new Error('OMP state contains an invalid transcript reference.');
    let source: string;
    try {
      source = await readFile(path.join(this.transcripts, pointer.file), 'utf8');
    } catch (error) {
      throw new Error(
        'OMP session transcript is unavailable. Existing review snapshots have not been overwritten.',
        { cause: error },
      );
    }
    if (Buffer.byteLength(source) > Math.max(this.maximumBytes, pointer.bytes))
      throw new Error('OMP session transcript exceeds its storage budget.');
    let turns: SavedSession['turns'];
    try {
      turns = z.array(turn).parse(JSON.parse(source));
    } catch (error) {
      throw new Error(
        'OMP session transcript is invalid. Existing review snapshots have not been overwritten.',
        { cause: error },
      );
    }
    if (turns.length !== expected)
      throw new Error('OMP session transcript is incomplete; reconnect or export it first.');
    saved.turns = turns;
    saved.turnCount = turns.length;
    saved.lastActivityAt = sessionActivityAt(saved);
    this.hydratedSessions.add(saved.id);
  }

  save(): Promise<void> {
    return this.enqueue(() => this.persist());
  }

  updateSessions(update: (data: StateStore['data']) => SavedSession[]): Promise<void> {
    return this.enqueue(async () => {
      const previous = this.data.sessions;
      const previousOwner = this.data.activeSessionId;
      this.data.sessions = update(this.data);
      try {
        await this.persist();
      } catch (error) {
        this.data.sessions = previous;
        this.data.activeSessionId = previousOwner;
        throw error;
      }
      const retained = new Set(this.data.sessions.map((saved) => saved.id));
      for (const id of this.transcriptSignatures.keys())
        if (!retained.has(id)) this.transcriptSignatures.delete(id);
      for (const id of this.hydratedSessions)
        if (!retained.has(id)) this.hydratedSessions.delete(id);
    });
  }

  private enqueue(action: () => Promise<void>): Promise<void> {
    const next = this.queue.then(action);
    this.queue = next.catch(() => {});
    return next;
  }
  private async writeTranscript(file: string, turns: SavedSession['turns']): Promise<number> {
    await mkdir(this.transcripts, { recursive: true, mode: 0o700 });
    const source = JSON.stringify(turns);
    const temporary = path.join(this.transcripts, `${file}.${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, source, { mode: 0o600, flag: 'wx' });
      await rename(temporary, path.join(this.transcripts, file));
    } finally {
      await rm(temporary, { force: true });
    }
    return Buffer.byteLength(source);
  }

  private keepWindow(saved: SavedSession): number {
    if (saved.archivedAt !== undefined) return 0;
    return this.windows.get(saved.id) ?? recentTurns;
  }

  private async persistedSessions(): Promise<SavedSession[]> {
    const sessions: SavedSession[] = [];
    for (const saved of this.data.sessions) {
      const pointer = saved.transcript;
      const hydrated = !pointer || this.hydratedSessions.has(saved.id);
      const keep = this.keepWindow(saved);
      if (saved.turns.length > keep) {
        const file = transcriptNameFor(saved.id);
        const signature = transcriptSignature(saved.turns);
        let bytes = pointer?.bytes ?? 0;
        if (this.transcriptSignatures.get(saved.id) !== signature) {
          bytes = await this.writeTranscript(file, saved.turns);
          this.transcriptSignatures.set(saved.id, signature);
        }
        saved.transcript = { file, turns: saved.turns.length, bytes };
        saved.turnCount = saved.turns.length;
      } else if (pointer && hydrated) {
        await rm(path.join(this.transcripts, pointer.file), { force: true });
        this.transcriptSignatures.delete(saved.id);
        delete saved.transcript;
        saved.turnCount = saved.turns.length;
      }
      if (saved.transcript || saved.turnCount !== undefined)
        saved.lastActivityAt = sessionActivityAt(saved);
      sessions.push({ ...saved, turns: keep ? saved.turns.slice(-keep) : [] });
    }
    return sessions;
  }

  private async stateSnapshot(): Promise<{ snapshot: string; bytes: number }> {
    const sessions = await this.persistedSessions();
    const snapshot = JSON.stringify({ ...this.data, sessions });
    return { snapshot, bytes: Buffer.byteLength(snapshot) };
  }

  private spillLive(keep: number): void {
    const candidates = this.data.sessions
      .filter((saved) => saved.archivedAt === undefined && saved.turns.length > keep)
      .sort((left, right) => (sessionActivityAt(left) ?? 0) - (sessionActivityAt(right) ?? 0));
    for (const saved of candidates) this.windows.set(saved.id, keep);
  }

  private evictionCandidates(): SavedSession[] {
    const protectedIds = protections(this.data, this.liveSessions());
    return this.data.sessions
      .filter((saved) => saved.archivedAt !== undefined && !protectedIds.has(saved.id))
      .sort(
        (left, right) =>
          left.archivedAt! - right.archivedAt! ||
          (sessionActivityAt(left) ?? 0) - (sessionActivityAt(right) ?? 0),
      );
  }

  private attachmentIds(saved: SavedSession): string[] {
    const ids = new Set<string>();
    for (const turn of saved.turns) {
      for (const attached of turn.attachments ?? [])
        if (attached.artifact) ids.add(attached.artifact.id);
      if (turn.attachment?.artifact) ids.add(turn.attachment.artifact.id);
    }
    return [...ids];
  }

  private async cleanupEvicted(evicted: readonly SavedSession[]): Promise<void> {
    for (const saved of evicted) {
      if (saved.transcript)
        await rm(path.join(this.transcripts, saved.transcript.file), { force: true }).catch(
          () => {},
        );
      this.transcriptSignatures.delete(saved.id);
      this.hydratedSessions.delete(saved.id);
    }
    const referenced = new Set<string>();
    for (const saved of this.data.sessions) {
      for (const id of this.attachmentIds(saved)) referenced.add(id);
    }
    for (const saved of evicted) {
      for (const id of this.attachmentIds(saved)) {
        if (!referenced.has(id))
          await rm(path.join(this.directory, 'attachments', id), { force: true }).catch(() => {});
      }
    }
  }

  private protectedError(): Error {
    const summary = [...protections(this.data, this.liveSessions()).entries()]
      .slice(0, 6)
      .map(([id, reasons]) => `${id.slice(0, 8)} (${protectionSummary(reasons)})`)
      .join(', ');
    return new Error(
      `OMP state exceeds its storage budget and every remaining session is protected${summary ? `: ${summary}` : ''}. Export or delete a session to continue.`,
    );
  }

  private async budgetSnapshot(): Promise<{ snapshot: string; bytes: number }> {
    const soft = this.maximumBytes * retentionPolicy.stateSoftWatermark;
    let result = await this.stateSnapshot();
    for (const keep of [16, 8]) {
      if (result.bytes <= soft) break;
      this.spillLive(keep);
      result = await this.stateSnapshot();
    }
    return result;
  }

  private async evictForBudget(
    initial: { snapshot: string; bytes: number },
    evicted: SavedSession[],
  ): Promise<{ snapshot: string; bytes: number }> {
    const queue = this.evictionCandidates();
    const target = this.maximumBytes * retentionPolicy.stateEvictionTarget;
    let result = initial;
    while (result.bytes > this.maximumBytes && queue.length) {
      const victim = queue.shift()!;
      evicted.push(victim);
      this.windows.delete(victim.id);
      this.data.sessions = this.data.sessions.filter((saved) => saved.id !== victim.id);
      if (this.data.activeSessionId === victim.id) this.data.activeSessionId = undefined;
      result = await this.stateSnapshot();
      if (result.bytes <= target) break;
    }
    return result;
  }

  private async persist(): Promise<void> {
    const started = performance.now();
    let bytes = 0;
    const previousSessions = this.data.sessions;
    const previousActive = this.data.activeSessionId;
    const evicted: SavedSession[] = [];
    try {
      let result = await this.budgetSnapshot();
      bytes = result.bytes;
      result = await this.evictForBudget(result, evicted);
      bytes = result.bytes;
      if (result.bytes > this.maximumBytes && result.bytes > this.persistedBytes)
        throw this.protectedError();
      const temporary = path.join(this.directory, `state-${randomUUID()}.tmp`);
      try {
        await writeFile(temporary, result.snapshot, { mode: 0o600, flag: 'wx' });
        await rename(temporary, path.join(this.directory, 'state.json'));
        this.persistedBytes = result.bytes;
      } finally {
        await rm(temporary, { force: true });
      }
      await this.cleanupEvicted(evicted);
    } catch (error) {
      this.data.sessions = previousSessions;
      this.data.activeSessionId = previousActive;
      throw error;
    } finally {
      this.onPersist?.(performance.now() - started, bytes);
    }
  }
}

export function transcriptSignature(turns: SavedSession['turns']): string {
  const last = turns.at(-1);
  const version = last?.status === 'running' ? 'running' : (last?.revision ?? 0);
  return `${turns.length}:${last?.id ?? ''}:${version}`;
}
