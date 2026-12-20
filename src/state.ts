import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { HistorySnapshot } from './history.js';
import { retentionPolicy } from './storage-policy.js';
import { recordChunkMetrics } from './stream-metrics.js';
import { usageSchema, type Usage } from './usage-schema.js';
import { protections, protectionSummary } from './session-protection.js';
import { StatePayloads, type StateSnapshot } from './state-payloads.js';
import { readTranscriptFile, writeTranscriptFile } from './state-transcripts.js';
import {
  turn,
  type ChatBlock,
  type SavedSession,
  type StateData,
  type Turn,
} from './state-schema.js';
export type { Attachment, AttachmentArtifact } from './attachment-state.js';
export type { ChatBlock, SavedSession, Turn };
export { sessionTitle } from './state-schema.js';
export { statePayloadDirectory } from './state-payloads.js';
export { webviewMessage } from './webview-messages.js';
const recentTurns = 32;
const transcriptDirectory = 'transcripts';
const spillWindows = [16, 8, 4, 2, 1, 0] as const;

interface SessionMetadata {
  saved: SavedSession;
  transcript?: SavedSession['transcript'];
  hasTranscript: boolean;
  turnCount?: number;
  hasTurnCount: boolean;
  lastActivityAt?: number;
  hasLastActivity: boolean;
}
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

export class StateStore {
  data: StateData = { version: 1, sessions: [], changes: [] };
  get persistedStateBytes(): number {
    return this.persistedBytes;
  }

  private queue: Promise<void> = Promise.resolve();
  private persistedBytes = 0;
  private readonly transcripts: string;
  private readonly payloads: StatePayloads;
  private readonly transcriptSignatures = new Map<string, string>();
  private readonly hydratedSessions = new Set<string>();
  private readonly windows = new Map<string, number>();
  private readonly transcriptRemovals = new Set<string>();
  private readonly transcriptWrites = new Set<string>();

  constructor(
    readonly directory: string,
    private readonly maximumBytes: number = retentionPolicy.maximumStateBytes,
    private readonly onPersist?: (ms: number, bytes: number) => void,
    private readonly liveSessions: () => readonly string[] = () => [],
  ) {
    this.transcripts = path.join(directory, transcriptDirectory);
    this.payloads = new StatePayloads(directory);
  }

  async load(): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    let source: string;
    try {
      source = await readFile(path.join(this.directory, 'state.json'), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw new Error(
          'OMP state could not be loaded. Existing review snapshots have not been overwritten.',
          { cause: error },
        );
      this.data.archivePolicyStartedAt ??= Date.now();
      return;
    }
    try {
      this.data = await this.payloads.load(source);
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
      throw new Error(
        'OMP state could not be loaded. Existing review snapshots have not been overwritten.',
        { cause: error },
      );
    }
  }
  /** Load the full transcript for a session whose older turns are paged to disk. */
  async hydrate(saved: SavedSession | undefined): Promise<void> {
    if (!saved?.transcript) return;
    const expected = Math.max(saved.transcript.turns, saved.turnCount ?? 0);
    if (saved.turns.length >= expected) return;
    const pointer = saved.transcript;
    const buffer = await readTranscriptFile(
      this.transcripts,
      pointer.file,
      Math.max(this.maximumBytes, pointer.bytes),
    );
    let turns: SavedSession['turns'];
    try {
      turns = z.array(turn).parse(JSON.parse(buffer.toString('utf8')));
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
    this.transcriptSignatures.set(saved.id, transcriptSignature(turns));
  }

  save(): Promise<void> {
    return this.enqueue(() => this.persist());
  }

  updateSessions(update: (data: StateStore['data']) => SavedSession[]): Promise<void> {
    return this.enqueue(async () => {
      const previous = { ...this.data };
      try {
        this.data.sessions = update(this.data);
        await this.persist();
      } catch (error) {
        Object.assign(this.data, previous);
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

  private keepWindow(saved: SavedSession): number {
    if (saved.archivedAt !== undefined) return 0;
    return this.windows.get(saved.id) ?? recentTurns;
  }

  private async persistedSessions(sessions: SavedSession[]): Promise<SavedSession[]> {
    const persisted: SavedSession[] = [];
    for (const saved of sessions) {
      const keep = this.keepWindow(saved);
      const pointer = saved.transcript;
      if (saved.turns.length > keep) {
        if (this.transcriptComplete(saved, pointer)) await this.spillSession(saved, pointer);
      } else if (pointer && this.hydratedSessions.has(saved.id)) {
        this.clearTranscript(saved, pointer);
      }
      this.touchActivity(saved);
      persisted.push({ ...saved, turns: keep ? saved.turns.slice(-keep) : [] });
    }
    return persisted;
  }

  private transcriptComplete(saved: SavedSession, pointer: SavedSession['transcript']): boolean {
    if (!pointer || this.hydratedSessions.has(saved.id)) return true;
    return saved.turns.length >= Math.max(pointer.turns, saved.turnCount ?? 0);
  }

  private async spillSession(
    saved: SavedSession,
    pointer: SavedSession['transcript'],
  ): Promise<void> {
    const signature = transcriptSignature(saved.turns);
    const stale = !pointer || this.transcriptSignatures.get(saved.id) !== signature;
    let file = pointer?.file ?? '';
    let bytes = pointer?.bytes ?? 0;
    if (stale) {
      const written = await writeTranscriptFile(this.transcripts, saved.turns);
      file = written.file;
      bytes = written.bytes;
      this.transcriptWrites.add(file);
      this.transcriptSignatures.set(saved.id, signature);
    }
    if (pointer && pointer.file !== file) this.transcriptRemovals.add(pointer.file);
    this.transcriptRemovals.delete(file);
    saved.transcript = { file, turns: saved.turns.length, bytes };
    saved.turnCount = saved.turns.length;
  }

  private clearTranscript(
    saved: SavedSession,
    pointer: NonNullable<SavedSession['transcript']>,
  ): void {
    this.transcriptRemovals.add(pointer.file);
    delete saved.transcript;
    saved.turnCount = saved.turns.length;
  }

  private touchActivity(saved: SavedSession): void {
    if (saved.transcript || saved.turnCount !== undefined)
      saved.lastActivityAt = sessionActivityAt(saved);
  }

  private async stateSnapshot(state: StateData, inlineTextBytes?: number): Promise<StateSnapshot> {
    const sessions = await this.persistedSessions(state.sessions);
    return this.payloads.snapshot(
      state,
      sessions,
      inlineTextBytes === undefined ? undefined : { inlineTextBytes },
    );
  }

  private spillLive(keep: number, sessions: readonly SavedSession[]): void {
    const candidates = sessions
      .filter((saved) => saved.archivedAt === undefined && saved.turns.length > keep)
      .sort((left, right) => (sessionActivityAt(left) ?? 0) - (sessionActivityAt(right) ?? 0));
    for (const saved of candidates) this.windows.set(saved.id, keep);
  }

  private evictionCandidates(state: StateData): SavedSession[] {
    const protectedIds = protections(state, this.liveSessions());
    return state.sessions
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

  private budgetError(state: StateData, bytes: number): Error {
    const summary = [...protections(state, this.liveSessions()).entries()]
      .slice(0, 6)
      .map(([id, reasons]) => `${id.slice(0, 8)} (${protectionSummary(reasons)})`)
      .join(', ');
    return new Error(
      `OMP state (${bytes} bytes) exceeds its storage budget even after paging history and review payloads${summary ? `; protected sessions: ${summary}` : ''}. Resolve or discard pending review changes, stop active work, archive and remove an unpinned session, export first if needed, or raise omp.storage.maximumStateMiB.`,
    );
  }

  private async budgetSnapshot(state: StateData): Promise<StateSnapshot> {
    const soft = this.maximumBytes * retentionPolicy.stateSoftWatermark;
    let result = await this.stateSnapshot(state);
    for (const keep of spillWindows) {
      if (result.bytes <= soft) break;
      this.spillLive(keep, state.sessions);
      result = await this.stateSnapshot(state);
    }
    return result;
  }

  private async evictForBudget(
    initial: StateSnapshot,
    evicted: SavedSession[],
    state: StateData,
    inlineTextBytes?: number,
  ): Promise<StateSnapshot> {
    const queue = this.evictionCandidates(state);
    const target = this.maximumBytes * retentionPolicy.stateEvictionTarget;
    let result = initial;
    while (result.bytes > this.maximumBytes && queue.length) {
      const victim = queue.shift()!;
      evicted.push(victim);
      this.windows.delete(victim.id);
      state.sessions = state.sessions.filter((saved) => saved.id !== victim.id);
      if (state.activeSessionId === victim.id) state.activeSessionId = undefined;
      this.data.sessions = this.data.sessions.filter((saved) => saved.id !== victim.id);
      if (this.data.activeSessionId === victim.id) this.data.activeSessionId = undefined;
      result = await this.stateSnapshot(state, inlineTextBytes);
      if (result.bytes <= target) break;
    }
    return result;
  }

  private sessionMetadata(sessions: readonly SavedSession[]): SessionMetadata[] {
    return sessions.map((saved) => ({
      saved,
      transcript: saved.transcript ? { ...saved.transcript } : undefined,
      hasTranscript: saved.transcript !== undefined,
      turnCount: saved.turnCount,
      hasTurnCount: saved.turnCount !== undefined,
      lastActivityAt: saved.lastActivityAt,
      hasLastActivity: saved.lastActivityAt !== undefined,
    }));
  }

  private restoreSessionMetadata(metadata: readonly SessionMetadata[]): void {
    for (const entry of metadata) {
      if (entry.hasTranscript) entry.saved.transcript = entry.transcript!;
      else delete entry.saved.transcript;
      if (entry.hasTurnCount) entry.saved.turnCount = entry.turnCount;
      else delete entry.saved.turnCount;
      if (entry.hasLastActivity) entry.saved.lastActivityAt = entry.lastActivityAt;
      else delete entry.saved.lastActivityAt;
    }
  }

  private restoreMap<Key, Value>(target: Map<Key, Value>, snapshot: ReadonlyMap<Key, Value>): void {
    target.clear();
    for (const [key, value] of snapshot) target.set(key, value);
  }

  private budgetAllows(size: number): boolean {
    if (size <= this.maximumBytes) return true;
    return this.persistedBytes > this.maximumBytes && size <= this.persistedBytes;
  }

  private async commitSnapshot(result: StateSnapshot): Promise<void> {
    const temporary = path.join(this.directory, `state-${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, result.snapshot, { mode: 0o600, flag: 'wx' });
      await rename(temporary, path.join(this.directory, 'state.json'));
      this.persistedBytes = result.bytes;
    } finally {
      await rm(temporary, { force: true });
    }
  }

  private async finishCommit(
    result: StateSnapshot,
    evicted: readonly SavedSession[],
    state: StateData,
  ): Promise<void> {
    const referenced = new Set<string>();
    for (const saved of state.sessions) if (saved.transcript) referenced.add(saved.transcript.file);
    const obsolete = [...this.transcriptRemovals, ...this.transcriptWrites].filter(
      (file) => !referenced.has(file),
    );
    await Promise.allSettled([
      ...obsolete.map((file) =>
        rm(path.join(this.transcripts, file), { force: true }).catch(() => {}),
      ),
      this.cleanupEvicted(evicted),
      this.payloads.prune(result.payloadIds),
    ]);
  }

  private async persist(): Promise<void> {
    const started = performance.now();
    let bytes = 0;
    const previous = { ...this.data };
    const snapshotState: StateData = {
      ...this.data,
      sessions: this.data.sessions.slice(),
      changes: this.data.changes.slice(),
    };
    const metadata = this.sessionMetadata(snapshotState.sessions);
    const signatures = new Map(this.transcriptSignatures);
    const windows = new Map(this.windows);
    this.transcriptRemovals.clear();
    this.transcriptWrites.clear();
    const evicted: SavedSession[] = [];
    try {
      let result = await this.budgetSnapshot(snapshotState);
      const inlineTextBytes = result.bytes > this.maximumBytes ? 0 : undefined;
      if (inlineTextBytes === 0) result = await this.stateSnapshot(snapshotState, 0);
      bytes = result.bytes;
      result = await this.evictForBudget(result, evicted, snapshotState, inlineTextBytes);
      bytes = result.bytes;
      if (!this.budgetAllows(result.bytes)) throw this.budgetError(snapshotState, result.bytes);
      await this.commitSnapshot(result);
      await this.finishCommit(result, evicted, snapshotState);
    } catch (error) {
      this.restoreSessionMetadata(metadata);
      this.restoreMap(this.transcriptSignatures, signatures);
      this.restoreMap(this.windows, windows);
      Object.assign(this.data, previous);
      const referenced = new Set<string>();
      for (const saved of this.data.sessions)
        if (saved.transcript) referenced.add(saved.transcript.file);
      await Promise.allSettled([
        ...[...this.transcriptWrites]
          .filter((file) => !referenced.has(file))
          .map((file) => rm(path.join(this.transcripts, file), { force: true })),
        this.payloads.discardUncommitted(),
      ]);
      this.transcriptWrites.clear();
      this.transcriptRemovals.clear();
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
