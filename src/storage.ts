import { protections } from './session-protection.js';
import {
  sessionActivityAt,
  sessionTurnCount,
  type SavedSession,
  type StateStore,
} from './state.js';

type StoredState = StateStore['data'];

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
    archivedAt: saved.archivedAt,
    pinned: saved.pinnedAt !== undefined,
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
