export type Protection =
  | 'active'
  | 'connected'
  | 'running'
  | 'pending-review'
  | 'history-recovery'
  | 'recovery-archive'
  | 'pinned';

interface ProtectionSession {
  id: string;
  archivedAt?: number;
  pinnedAt?: number;
  turns: readonly { status: string }[];
  historyTransition?: { archiveId: string };
}

export interface ProtectionData {
  activeSessionId?: string;
  sessions: readonly ProtectionSession[];
  changes: readonly { sessionId: string }[];
}

/** Every reason a session must not be removed automatically. */
export function protections(
  data: ProtectionData,
  liveIds: readonly string[] = [],
): Map<string, Set<Protection>> {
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
    if (saved.pinnedAt !== undefined) protect(saved.id, 'pinned');
    if (saved.turns.some((current) => current.status === 'running')) protect(saved.id, 'running');
    if (saved.historyTransition) {
      protect(saved.id, 'history-recovery');
      protect(saved.historyTransition.archiveId, 'recovery-archive');
    }
  }
  return result;
}

export function protectionSummary(reasons: Iterable<Protection>): string {
  return [...new Set(reasons)].sort().join(', ');
}
