import {
  sessionActivityAt,
  sessionTurnCount,
  type SavedSession,
  type StateStore,
} from './state.js';

type StoredState = StateStore['data'];
type Protection =
  | 'active'
  | 'connected'
  | 'running'
  | 'pending-review'
  | 'history-recovery'
  | 'recovery-archive'
  | 'user-archive';

function bytes(value: string): number {
  return Buffer.byteLength(value, 'utf8');
}

function sessionContent(saved: SavedSession) {
  const attachments = saved.turns.flatMap(
    (current) => current.attachments ?? (current.attachment ? [current.attachment] : []),
  );
  const activity = saved.turns.map((current) => current.endedAt ?? current.startedAt);
  return {
    id: saved.id,
    label: saved.label,
    turns: sessionTurnCount(saved),
    serializedBytes: bytes(JSON.stringify(saved)),
    transcriptBytes: saved.transcript?.bytes ?? 0,
    attachmentCount: attachments.length,
    attachmentTextBytes: attachments.reduce(
      (total, attached) =>
        total +
        (attached.artifact?.kind === 'text' ? attached.artifact.bytes : bytes(attached.text)),
      0,
    ),
    attachmentImageBytes: attachments.reduce(
      (total, attached) =>
        total +
        (attached.artifact?.kind === 'image'
          ? attached.artifact.bytes
          : attached.image
            ? Buffer.byteLength(attached.image.data, 'base64')
            : 0),
      0,
    ),
    lastActivityAt:
      sessionActivityAt(saved) ??
      activity.reduce<number | undefined>(
        (latest, at) => (latest === undefined ? at : Math.max(latest, at)),
        undefined,
      ),
    nativeFiles: [...new Set([saved.sessionFile, saved.historyTransition?.before.fileName])].filter(
      (name): name is string => name !== undefined,
    ),
  };
}

function protections(data: StoredState, liveIds: readonly string[] = []) {
  const result = new Map<string, Set<Protection>>();
  const protect = (id: string, reason: Protection) => {
    const reasons = result.get(id) ?? new Set<Protection>();
    reasons.add(reason);
    result.set(id, reasons);
  };
  if (data.activeSessionId !== undefined) protect(data.activeSessionId, 'active');
  for (const id of liveIds) if (id !== data.activeSessionId) protect(id, 'connected');
  for (const change of data.changes) protect(change.sessionId, 'pending-review');
  for (const saved of data.sessions) {
    if (saved.archivedAt !== undefined) protect(saved.id, 'user-archive');
    if (saved.turns.some((current) => current.status === 'running')) protect(saved.id, 'running');
    if (saved.historyTransition) {
      protect(saved.id, 'history-recovery');
      protect(saved.historyTransition.archiveId, 'recovery-archive');
    }
  }
  return result;
}

function reviewTextBytes(changes: StoredState['changes']): number {
  return changes.reduce(
    (total, change) =>
      total +
      [
        change.before,
        change.after,
        change.intermediate,
        change.destination?.after,
        change.hunkIntent?.before,
        change.hunkIntent?.after,
      ].reduce<number>((sum, text) => sum + (typeof text === 'string' ? bytes(text) : 0), 0),
    0,
  );
}

export function planSessionRemoval(
  data: StoredState,
  ids: readonly string[],
  liveIds: readonly string[] = [],
): SavedSession[] {
  if (!ids.length || new Set(ids).size !== ids.length)
    throw new Error('Select distinct sessions to remove.');
  const protectedIds = protections(data, liveIds);
  const known = new Map(data.sessions.map((saved) => [saved.id, saved]));
  if (known.size !== data.sessions.length || [...protectedIds.keys()].some((id) => !known.has(id)))
    throw new Error('Storage references are ambiguous; no sessions can be removed.');
  return ids.map((id) => {
    const saved = known.get(id);
    if (!saved) throw new Error('A selected session no longer exists.');
    if (protectedIds.has(id))
      throw new Error('A selected session is protected by active work or recovery.');
    return saved;
  });
}

export function inspectStorage(data: StoredState, liveIds: readonly string[] = []) {
  const protectedIds = protections(data, liveIds);
  const known = new Set(data.sessions.map((saved) => saved.id));
  const sessions = data.sessions.map((saved) => ({
    ...sessionContent(saved),
    protectedBy: [...(protectedIds.get(saved.id) ?? [])],
  }));
  return {
    formatVersion: 1,
    retention: 'manual',
    automaticDeletion: false,
    serializedStateBytes: bytes(JSON.stringify(data)),
    sessionCount: sessions.length,
    protectedSessionCount: sessions.filter((saved) => saved.protectedBy.length > 0).length,
    turnCount: sessions.reduce((total, saved) => total + saved.turns, 0),
    attachmentCount: sessions.reduce((total, saved) => total + saved.attachmentCount, 0),
    attachmentTextBytes: sessions.reduce((total, saved) => total + saved.attachmentTextBytes, 0),
    attachmentImageBytes: sessions.reduce((total, saved) => total + saved.attachmentImageBytes, 0),
    reviewCount: data.changes.length,
    reviewTextBytes: reviewTextBytes(data.changes),
    missingSessionIds: [...protectedIds.keys()].filter((id) => !known.has(id)),
    sessions,
  };
}
