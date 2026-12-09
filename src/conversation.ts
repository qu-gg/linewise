import type { OmpClient } from './acp.js';
import type { HistorySnapshot } from './history.js';
import {
  cloneSession,
  reconcileHistory,
  type SavedSession,
  type StateStore,
  type Turn,
} from './state.js';

function verifiedTurn(session: SavedSession | undefined, id: string) {
  const index = session?.turns.findIndex((current) => current.id === id) ?? -1;
  const selected = session?.turns[index];
  if (!session || !selected?.history || session.historyTransition)
    throw new Error('This turn has no verified native history boundary.');
  return { session, index, selected, history: selected.history };
}

export function historyBoundary(
  client: OmpClient | undefined,
  session: SavedSession | undefined,
  id: string,
  boundary: 'before' | 'after',
) {
  if (!client?.connected || !client.historyAvailable)
    throw new Error('This turn has no verified native history boundary.');
  const target = verifiedTurn(session, id);
  if (boundary === 'after' && target.selected.status !== 'completed')
    throw new Error('Fork after a completed turn, or fork before this prompt.');
  const entryId =
    boundary === 'before' ? target.history.promptEntryId : target.history.afterEntryId;
  if (!entryId) throw new Error('The requested history boundary is unavailable.');
  return { ...target, client, entryId };
}

/**
 * A cancelled turn that never bound a native user entry has nothing to rewind:
 * it can be removed locally and its prompt restored as a draft.
 */
export function revivableTurn(session: SavedSession | undefined, id: string) {
  if (!session || session.historyTransition)
    throw new Error('This prompt cannot be restored in the current history state.');
  const index = session.turns.findIndex((current) => current.id === id);
  const selected = session.turns[index];
  if (!selected) throw new Error('That prompt is no longer in this session.');
  if (selected.history)
    throw new Error('This prompt has a native history boundary; edit it through history.');
  if (selected.status !== 'cancelled' && selected.status !== 'failed')
    throw new Error('Only a cancelled or failed prompt can be restored without native history.');
  if (index !== session.turns.length - 1)
    throw new Error('Restore a cancelled prompt before the conversation continues.');
  return { session, index, selected };
}

export interface BranchHost {
  client: OmpClient | undefined;
  store: StateStore;
  session(): SavedSession | undefined;
  closeBrowser(): Promise<void>;
  adopt(cloned: SavedSession, selected: Turn, before: boolean): Promise<void>;
}

export interface BranchOutcome {
  selected: Turn;
  send?: string;
  draft?: string;
  detached: boolean;
}

/**
 * Branch or revive a prompt. A cancelled turn without a native boundary is
 * removed locally; everything else goes through native history.
 */
export async function branchSession(
  host: BranchHost,
  id: string,
  boundary: 'before' | 'after',
  replacement?: string,
  draftReplacement = false,
): Promise<BranchOutcome> {
  await host.store.hydrate(host.session());
  const current = host.session()?.turns.find((turn) => turn.id === id);
  if (replacement !== undefined && !current?.history) {
    const target = revivableTurn(host.session(), id);
    await host.closeBrowser();
    target.session.turns.splice(target.index, 1);
    await host.store.save();
    return {
      selected: target.selected,
      detached: true,
      ...(draftReplacement ? { draft: replacement } : { send: replacement }),
    };
  }
  const target = historyBoundary(host.client, host.session(), id, boundary);
  await host.closeBrowser();
  const cloned = await branchConversation(host.store, target, boundary, replacement !== undefined);
  if (cloned) await host.adopt(cloned, target.selected, boundary === 'before');
  return {
    selected: target.selected,
    detached: false,
    ...(replacement !== undefined
      ? { send: replacement }
      : boundary === 'before'
        ? { draft: target.selected.prompt }
        : {}),
  };
}

interface BranchContext {
  store: StateStore;
  target: ReturnType<typeof historyBoundary>;
  forkId: string;
  before: HistorySnapshot;
  snapshot: HistorySnapshot;
}

async function editConversation({ store, target, forkId, before, snapshot }: BranchContext) {
  const { client, session, entryId, index } = target;
  const backup = cloneSession(
    session,
    forkId,
    snapshot,
    session.turns.length,
    `${session.label} (before edit)`,
  );
  // The pre-edit conversation is a recovery copy, not a live chat. Archive it so
  // the sidebar does not present it as a duplicate of the session being edited.
  backup.archivedAt = Date.now();
  store.data.sessions.push(backup);
  session.historyTransition = { before, entryId, keepTurns: index, archiveId: forkId };
  await store.save();
  await client.closeSession(forkId);
  const after = await client.history({
    action: 'navigate',
    sessionId: before.sessionId,
    leafId: before.leafId,
    entryId,
  });
  if (reconcileHistory(session, after) !== 'rewound')
    throw new Error('OMP did not move to the requested prompt boundary.');
  await store.save();
}

async function forkConversation(context: BranchContext, boundary: 'before' | 'after') {
  const { store, target, forkId, snapshot } = context;
  const { client, session, index, entryId } = target;
  const sourceHandle = client.sessionId!;
  const after = await client.history(
    { action: 'navigate', sessionId: snapshot.sessionId, leafId: snapshot.leafId, entryId },
    forkId,
  );
  const cloned = cloneSession(
    session,
    forkId,
    after,
    index + (boundary === 'after' ? 1 : 0),
    `${session.label} (fork)`,
  );
  store.data.sessions.push(cloned);
  store.data.activeSessionId = cloned.id;
  await store.save();
  await client.selectSession(cloned.id);
  await client.closeSession(sourceHandle);
  return cloned;
}

export async function branchConversation(
  store: StateStore,
  target: ReturnType<typeof historyBoundary>,
  boundary: 'before' | 'after',
  editing: boolean,
) {
  const { client, history, entryId } = target;
  let forkId: string | undefined;
  try {
    const before = await client.history();
    if (
      history.sessionId !== before.sessionId ||
      !before.entries.some((entry) => entry.id === entryId)
    )
      throw new Error('History changed; reconnect before retrying.');
    forkId = (await client.fork()).sessionId;
    const snapshot = await client.history({ action: 'inspect' }, forkId);
    const context = { store, target, forkId, before, snapshot };
    if (editing) await editConversation(context);
    else return await forkConversation(context, boundary);
  } catch (error) {
    if (forkId && !store.data.sessions.some((session) => session.id === forkId))
      await client.closeSession(forkId).catch(() => {});
    await client.stop();
    throw error;
  }
  return undefined;
}
