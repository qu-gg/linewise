import test from 'node:test';
import assert from 'node:assert/strict';
import { revivableTurn } from '../conversation.js';
import { finishHistory } from '../session-prompt.js';
import type { SavedSession, Turn } from '../state.js';

function session(turns: Turn[], overrides: Partial<SavedSession> = {}): SavedSession {
  return { id: 'local', root: 'file:///workspace', label: 'Session', turns, ...overrides };
}

function turn(overrides: Partial<Turn> = {}): Turn {
  return {
    id: 'turn',
    prompt: 'Try again',
    status: 'cancelled',
    startedAt: 1,
    blocks: [],
    ...overrides,
  };
}

test('a cancelled or failed last turn without a native boundary is locally revivable', () => {
  for (const status of ['cancelled', 'failed'] as const) {
    const current = session([turn({ status })]);
    const target = revivableTurn(current, 'turn');
    assert.equal(target.index, 0);
    assert.equal(target.selected.status, status);
  }
});

test('local revival refuses history-bound, active, completed and non-last turns', () => {
  assert.throws(
    () =>
      revivableTurn(
        session([
          turn({
            status: 'completed',
            history: { sessionId: 'native', promptEntryId: 'entry', afterEntryId: null },
          }),
        ]),
        'turn',
      ),
    /native history boundary/,
  );
  assert.throws(() => revivableTurn(session([turn()]), 'missing'), /no longer in this session/);
  assert.throws(() => revivableTurn(session([turn({ status: 'running' })]), 'turn'), /cancelled/);
  assert.throws(() => revivableTurn(session([turn({ status: 'completed' })]), 'turn'), /cancelled/);
  assert.throws(
    () => revivableTurn(session([turn(), turn({ id: 'later', status: 'completed' })]), 'turn'),
    /before the conversation continues/,
  );
  assert.throws(
    () =>
      revivableTurn(
        session([turn()], {
          historyTransition: {
            before: { sessionId: 'native', leafId: null, entries: [] },
            entryId: 'entry',
            keepTurns: 1,
            archiveId: 'archive',
          },
        }),
        'turn',
      ),
    /current history state/,
  );
});

test('a transient history probe failure keeps history controls available', async () => {
  const log: string[] = [];
  const client = {
    connected: true,
    historyAvailable: true,
    history: async () => {
      throw new Error('Wait for the current OMP operation.');
    },
  };
  const run = {
    client,
    current: turn(),
    session: session([]),
    valid: () => true,
    log: (message: string) => log.push(message),
  } as unknown as Parameters<typeof finishHistory>[0];
  await finishHistory(run, { sessionId: 'native', leafId: null, entries: [] });
  assert.equal(client.historyAvailable, true);
  assert.match(log[0]!, /history controls remain available/);
});

test('a lost history capability stays disabled when the probe reports it', async () => {
  const client = {
    connected: true,
    historyAvailable: false,
    history: async () => {
      throw new Error('Native history control is unavailable.');
    },
  };
  const run = {
    client,
    current: turn(),
    session: session([]),
    valid: () => true,
    log: () => {},
  } as unknown as Parameters<typeof finishHistory>[0];
  await finishHistory(run, { sessionId: 'native', leafId: null, entries: [] });
  assert.equal(client.historyAvailable, false);
});
