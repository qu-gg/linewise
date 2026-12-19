import { rm } from 'node:fs/promises';
import path from 'node:path';
import { changeLineStats } from './review-presentation.js';
import { actionableChange } from './review-actionable.js';
import { protections, protectionSummary } from './session-protection.js';
import {
  sessionActivityAt,
  sessionTitle,
  sessionTurnCount,
  type SavedSession,
  type StateStore,
} from './state.js';

export function reconcileActiveSession(data: StateStore['data']): void {
  if (
    data.activeSessionId !== undefined &&
    !data.sessions.some((saved) => saved.id === data.activeSessionId)
  )
    data.activeSessionId = undefined;
}

export function assertSessionResumable(saved: SavedSession | undefined) {
  if (saved?.archivedAt !== undefined)
    throw new Error('Restore this archived session before resuming it.');
}

export function dropEmptySession(
  store: StateStore,
  replace: SavedSession,
  activeId: string | undefined,
  changes: (sessionId: string) => number,
  attachments: (sessionId: string) => number,
  clearAttachments: (sessionId: string) => void,
): SavedSession | undefined {
  if (
    replace.id === activeId ||
    replace.archivedAt !== undefined ||
    replace.historyTransition ||
    replace.handoff ||
    replace.turns.length > 0 ||
    changes(replace.id) ||
    attachments(replace.id) > 0
  )
    return undefined;
  store.data.sessions = store.data.sessions.filter((session) => session.id !== replace.id);
  clearAttachments(replace.id);
  return replace;
}

export type SessionAction =
  'renameSession' | 'archiveSession' | 'restoreSession' | 'keepSession' | 'unkeepSession';
export interface SessionRequest {
  type: SessionAction | 'openSession' | 'resumeSession' | 'removeSession';
  id: string;
  title?: string;
}
export function isSessionRequest(request: { type: string }): request is SessionRequest {
  return [
    'renameSession',
    'archiveSession',
    'restoreSession',
    'keepSession',
    'unkeepSession',
    'openSession',
    'resumeSession',
    'removeSession',
  ].includes(request.type);
}

type ChangeTotals = Map<string, { added: number; removed: number }>;

function listedSession(
  saved: SavedSession,
  data: StateStore['data'],
  reviewed: Set<string>,
  totals: ChangeTotals,
  attachments: (sessionId: string) => number,
) {
  const empty = sessionTurnCount(saved) === 0 && !saved.handoff;
  const total = totals.get(saved.id) ?? { added: 0, removed: 0 };
  // Archive size is only rendered for archived rows. Live sessions stream
  // mutable turn text, so serializing them here makes every published snapshot
  // unstable and rewrites the active webview chrome.
  const archiveBytes =
    saved.archivedAt !== undefined
      ? (saved.transcript?.bytes ?? Buffer.byteLength(JSON.stringify(saved), 'utf8'))
      : 0;
  return {
    id: saved.id,
    title: (saved.title ?? (empty ? 'New Session' : saved.label)).slice(0, 200),
    root: saved.root,
    archived: saved.archivedAt !== undefined,
    pinned: saved.pinnedAt !== undefined,
    archiveBytes,
    active: data.activeSessionId === saved.id,
    empty,
    titled: saved.title !== undefined,
    turns: sessionTurnCount(saved),
    attachments: attachments(saved.id),
    pendingReview: reviewed.has(saved.id),
    recovering: saved.historyTransition !== undefined,
    lastActivityAt: sessionActivityAt(saved) ?? 0,
    added: total.added,
    removed: total.removed,
  };
}

export function sessionList(
  data: StateStore['data'],
  attachments: (sessionId: string) => number = () => 0,
) {
  const reviewed = new Set<string>();
  const totals: ChangeTotals = new Map();
  for (const change of data.changes) {
    if (!actionableChange(change)) continue;
    reviewed.add(change.sessionId);
    const stats = changeLineStats(change);
    const total = totals.get(change.sessionId) ?? { added: 0, removed: 0 };
    total.added += stats.added;
    total.removed += stats.removed;
    totals.set(change.sessionId, total);
  }
  return [...data.sessions]
    .reverse()
    .map((saved) => listedSession(saved, data, reviewed, totals, attachments))
    .sort((first, second) => second.lastActivityAt - first.lastActivityAt);
}

export async function editSession(
  store: StateStore,
  id: string,
  action: SessionAction,
  title?: string,
) {
  const renamed = action === 'renameSession' ? sessionTitle.parse(title) : undefined;
  const saved = store.data.sessions.find((session) => session.id === id);
  if (saved?.transcript && (action === 'archiveSession' || action === 'restoreSession'))
    await store.hydrate(saved);
  await store.updateSessions((data) => {
    const saved = data.sessions.find((session) => session.id === id);
    if (!saved) throw new Error('The selected session no longer exists.');
    if (saved.historyTransition || saved.turns.some((turn) => turn.status === 'running'))
      throw new Error('Wait for the session operation to finish.');
    if (action === 'archiveSession' && data.activeSessionId === id)
      data.activeSessionId = undefined;
    return data.sessions.map((session) => {
      if (session.id !== id) return session;
      if (action === 'renameSession') return { ...session, title: renamed };
      if (action === 'keepSession') return { ...session, pinnedAt: Date.now() };
      if (action === 'unkeepSession') return { ...session, pinnedAt: undefined };
      return {
        ...session,
        archivedAt: action === 'archiveSession' ? Date.now() : undefined,
        pinnedAt: undefined,
      };
    });
  });
}

function attachmentIds(saved: SavedSession): string[] {
  const ids = new Set<string>();
  for (const turn of saved.turns) {
    for (const attached of turn.attachments ?? [])
      if (attached.artifact) ids.add(attached.artifact.id);
    if (turn.attachment?.artifact) ids.add(turn.attachment.artifact.id);
  }
  return [...ids];
}

export async function removeSession(
  store: StateStore,
  id: string,
  liveIds: readonly string[] = [],
): Promise<SavedSession> {
  const selected = store.data.sessions.find((session) => session.id === id);
  if (!selected) throw new Error('The selected session no longer exists.');
  if (selected.archivedAt === undefined)
    throw new Error('Only archived sessions can be removed from the archive.');
  const reasons = protections(store.data, liveIds).get(id);
  const blocking = reasons
    ? [...reasons].filter((reason) => reason !== 'pinned' && reason !== 'pending-review')
    : [];
  if (blocking.length)
    throw new Error(`The archived session is protected (${protectionSummary(blocking)}).`);
  const transcript = selected.transcript;
  const native = [selected.sessionFile, selected.historyTransition?.before.fileName].filter(
    (name): name is string => name !== undefined,
  );
  const attachments = attachmentIds(selected);
  await store.updateSessions((data) => {
    data.changes = data.changes.filter((change) => change.sessionId !== id);
    return data.sessions.filter((session) => session.id !== id);
  });
  await removePayloads(store, transcript, native, attachments);
  return selected;
}

async function removePayloads(
  store: StateStore,
  transcript: SavedSession['transcript'],
  native: readonly string[],
  attachments: readonly string[],
): Promise<void> {
  if (transcript) await unlinkQuietly(path.join(store.directory, 'transcripts', transcript.file));
  for (const name of native) {
    if (/^[\w.-]+\.jsonl$/.test(name))
      await unlinkQuietly(path.join(store.directory, 'omp-sessions', name));
  }
  const referenced = new Set<string>();
  for (const session of store.data.sessions) {
    for (const artifact of attachmentIds(session)) referenced.add(artifact);
  }
  for (const artifact of attachments) {
    if (!referenced.has(artifact))
      await unlinkQuietly(path.join(store.directory, 'attachments', artifact));
  }
}

async function unlinkQuietly(file: string): Promise<void> {
  await rm(file, { force: true }).catch(() => {});
}

export async function inspectSession(store: StateStore, id: string) {
  const selected = store.data.sessions.find((session) => session.id === id);
  if (!selected) throw new Error('The selected session no longer exists.');
  await store.hydrate(selected);
  await store.updateSessions((data) => {
    if (!data.sessions.some((session) => session.id === id))
      throw new Error('The selected session no longer exists.');
    data.activeSessionId = id;
    return data.sessions;
  });
}
