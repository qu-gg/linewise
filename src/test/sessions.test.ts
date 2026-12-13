import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { StateStore, cloneSession, type SavedSession, type Turn } from '../state.js';
import {
  editSession,
  inspectSession,
  reconcileActiveSession,
  removeSession,
  sessionList,
} from '../sessions.js';
import { PROMPT_HISTORY_LIMIT, promptRecents } from '../session-presentation.js';
import { planSessionRemoval, inspectStorage } from '../storage.js';
import { setup } from './extension-setup.js';
import { OmpClient, transport } from './acp-fixture.js';
import {
  instructionArguments,
  workspaceInstructions,
  withInstructionSnapshot,
} from '../workspace-instructions.js';

test('workspace instructions use bounded canonical sources and private immutable startup captures', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'omp-instructions-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const root = path.join(directory, 'root');
  await mkdir(root);
  const read = (target: string) => readFile(target, 'utf8');
  assert.match(await workspaceInstructions(root, read), /Linewise agent guide/);
  assert.match(await workspaceInstructions(root, read), /read tool rejects/);
  assert.deepEqual(instructionArguments(), ['--no-context-files', '--no-rules', '--no-skills']);
  await writeFile(path.join(root, 'AGENTS.md'), 'ROOT @../outside.md');
  const initial = await workspaceInstructions(root, read);
  assert.match(initial, /Linewise agent guide[\s\S]*ROOT/);
  await mkdir(path.join(root, '.github'));
  await writeFile(path.join(root, '.github/copilot-instructions.md'), 'COPILOT');
  assert.match(await workspaceInstructions(root, read), /COPILOT/);
  await mkdir(path.join(root, '.omp'));
  const native = path.join(root, '.omp/AGENTS.md');
  await writeFile(native, 'NATIVE');
  assert.match(await workspaceInstructions(root, read), /NATIVE/);
  assert.match(await workspaceInstructions(root, async () => null), /Linewise agent guide/);
  let capture = '';
  await withInstructionSnapshot(directory, initial, async (file) => {
    capture = file;
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.deepEqual(instructionArguments(file), [
      '--no-context-files',
      '--no-rules',
      '--no-skills',
      '--append-system-prompt',
      file,
    ]);
    await writeFile(path.join(root, 'AGENTS.md'), 'CHANGED');
    assert.equal(await readFile(file, 'utf8'), initial);
  });
  await assert.rejects(stat(capture), { code: 'ENOENT' });
  await assert.rejects(
    withInstructionSnapshot(directory, '', async (file) => {
      capture = file;
      throw new Error('startup refused');
    }),
    /startup refused/,
  );
  await assert.rejects(stat(capture), { code: 'ENOENT' });
  await writeFile(native, 'x'.repeat(65537));
  await assert.rejects(workspaceInstructions(root, read), /64 KiB/);
  await writeFile(native, 'NATIVE');
  await assert.rejects(
    workspaceInstructions(root, async () => 'x'.repeat(65537)),
    /64 KiB/,
  );
  await rm(native);
  await mkdir(native);
  await assert.rejects(workspaceInstructions(root, read), /regular/);
  await rm(native, { recursive: true });
  const outside = path.join(directory, 'outside.md');
  await writeFile(outside, 'OUTSIDE');
  await symlink(outside, native);
  await assert.rejects(workspaceInstructions(root, read), /outside/);
  await rm(native);
  await symlink(path.join(directory, 'missing.md'), native);
  assert.match(await workspaceInstructions(root, read), /COPILOT/);
  await assert.rejects(
    workspaceInstructions(root, async () => {
      throw new Error('read refused');
    }),
    /read refused/,
  );
});

test('legacy sessions gain reversible archive and title metadata without changing conversation or native identity', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'omp-session-metadata-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const original = {
    id: 'original',
    label: 'Original label',
    root: 'file:///workspace',
    sessionFile: 'original.jsonl',
    turns: [],
  };
  await writeFile(
    path.join(directory, 'state.json'),
    JSON.stringify({ version: 1, sessions: [original], changes: [] }),
  );
  const store = new StateStore(directory);
  await store.load();
  assert.equal(sessionList(store.data)[0]!.archived, false);
  await editSession(store, 'original', 'renameSession', '  Renamed session  ');
  await inspectSession(store, 'original');
  assert.equal(store.data.activeSessionId, 'original');
  await editSession(store, 'original', 'archiveSession');
  assert.equal(store.data.activeSessionId, undefined);
  const reopened = new StateStore(directory);
  await reopened.load();
  assert.equal(reopened.data.sessions[0]!.title, 'Renamed session');
  assert.equal(sessionList(reopened.data)[0]!.archived, true);
  assert.deepEqual(
    planSessionRemoval(reopened.data, ['original']).map((saved) => saved.id),
    ['original'],
  );
  assert.deepEqual(inspectStorage(reopened.data).sessions[0]!.protectedBy, []);
  await editSession(reopened, 'original', 'restoreSession');
  const restored = reopened.data.sessions[0]!;
  assert.equal(restored.title, 'Renamed session');
  assert.equal(restored.archivedAt, undefined);
  assert.equal(restored.pinnedAt, undefined);
  assert.deepEqual(restored.turns, original.turns);
  const cloned = cloneSession(
    { ...original, title: 'Source title', archivedAt: 1 },
    'copy',
    { sessionId: 'native', fileName: 'copy.jsonl', entries: [], leafId: null },
    0,
    'Recovery copy',
  );
  assert.equal(cloned.title, undefined);
  assert.equal(cloned.archivedAt, undefined);
  assert.equal(cloned.label, 'Recovery copy');
});

test('session manager archives idle owners, inspects without generation and requires explicit restore/resume', async (context) => {
  const host = await setup(context);
  await host.request({ type: 'connect' });
  const id = host.status()!.sessionId!;
  await host.request({ type: 'renameSession', id, title: 'Custom title' });
  assert.equal(host.status()!.session, 'Custom title');
  let generations = 0;
  transport.onPrompt = async () => {
    generations++;
  };
  await host.request({ type: 'archiveSession', id });
  assert.equal(host.status()!.connected, false);
  assert.equal(host.status()!.sessionId, undefined);
  assert.equal(host.status()!.sessions[0]!.archived, true);
  await assert.rejects(host.request({ type: 'resumeSession', id }), /Restore/);
  await host.request({ type: 'openSession', id });
  assert.equal(host.status()!.sessionId, id);
  assert.equal(host.status()!.connected, false);
  assert.equal(generations, 0);
  await assert.rejects(host.request({ type: 'connect' }), /Restore/);
  assert.equal(host.status()!.sessionId, id);
  assert.equal(host.status()!.connected, false);
  await host.request({ type: 'restoreSession', id });
  await host.request({ type: 'resumeSession', id });
  assert.equal(host.status()!.connected, true);
  assert.equal(generations, 0);
  await assert.rejects(host.request({ type: 'openSession', id: 'foreign' }), /no longer exists/);
});

test('new sessions start a parallel child and keep each prior chat record', async (context) => {
  const host = await setup(context);
  await host.request({ type: 'connect' });
  const first = host.status()!.sessionId!;
  assert.equal(host.storedState!().sessions.length, 1);
  assert.equal(host.status()!.session, 'New Session');

  const second = 'second-native';
  transport.nextSessionId = second;
  await host.request({ type: 'new' });
  assert.equal(host.storedState!().sessions.length, 2);
  assert.equal(host.status()!.sessionId, second);
  assert.equal(transport.clients.find((client) => client.sessionId === first)!.connected, true);

  await host.request({ type: 'prompt', text: 'First prompt' });
  assert.equal(host.status()!.turns.length, 1);
  transport.nextSessionId = 'third-native';
  await host.request({ type: 'new' });
  assert.equal(host.storedState!().sessions.length, 3);
  assert.equal(host.status()!.sessionId, 'third-native');
  assert.equal(
    host.storedState!().sessions.find((session) => session.id === second)!.turns.length,
    1,
  );
  assert.equal(transport.clients.find((client) => client.sessionId === second)!.connected, true);
});

test('a failed first connect restores staged attachments instead of clearing them', async (context) => {
  const host = await setup(context);
  await host.attachSnapshots!([
    {
      kind: 'file',
      label: 'staged.txt',
      uri: 'file:///workspace/staged.txt',
      text: 'Staged context',
    },
  ]);
  assert.equal(host.status()!.attachments.length, 1);
  const save = StateStore.prototype.save;
  context.after(() => {
    StateStore.prototype.save = save;
  });
  StateStore.prototype.save = async () => {
    throw new Error('state save failed');
  };
  await assert.rejects(host.request({ type: 'connect' }), /state save failed/);
  StateStore.prototype.save = save;
  assert.equal(host.storedState!().sessions.length, 0);
  assert.equal(host.status()!.attachments.length, 1);
  assert.equal(host.status()!.attachments[0]!.label, 'staged.txt');
});

test('a new chat retains an idle empty chat that still owns attached context', async (context) => {
  const host = await setup(context);
  await host.request({ type: 'connect' });
  const original = host.status()!.sessionId!;
  const data = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]).toString('base64');
  await host.request({ type: 'pasteImages', images: [{ mimeType: 'image/png', data }] });
  assert.equal(host.status()!.attachments.length, 1);

  transport.nextSessionId = 'context-native';
  await host.request({ type: 'new' });

  assert.equal(host.status()!.sessionId, 'context-native');
  assert.deepEqual(host.status()!.attachments, []);
  assert.equal(host.storedState!().sessions.length, 2);
  const retained = host.status()!.sessions.find((session) => session.id === original)!;
  assert.equal(retained.empty, true);
  assert.equal(retained.active, false);
  assert.equal(retained.attachments, 1);
  assert.equal(
    host.storedState!().sessions.find((session) => session.id === original)!.turns.length,
    0,
  );
});

test('a fresh connection refuses a non-empty native identity collision', async (context) => {
  const host = await setup(context);
  await host.request({ type: 'connect' });
  await host.request({ type: 'prompt', text: 'Existing prompt' });
  const before = host.storedState!();
  await assert.rejects(host.request({ type: 'new' }), /existing session identity/);
  assert.equal(host.storedState!().sessions.length, 1);
  assert.equal(host.status()!.sessionId, before.activeSessionId);
  assert.equal(host.status()!.turns.length, 1);
  assert.equal(host.status()!.turns[0]!.prompt, 'Existing prompt');
});

test('a failed connection removes only the empty session it created', async (context) => {
  const host = await setup(context);
  await host.request({ type: 'connect' });
  const original = host.storedState!().sessions.map((session) => session.id);
  transport.nextSessionId = 'failing-native';
  const start = OmpClient.prototype.start;
  const history = OmpClient.prototype.history;
  context.after(() => {
    OmpClient.prototype.start = start;
    OmpClient.prototype.history = history;
  });
  OmpClient.prototype.start = async function (options) {
    await start.call(this, options);
    this.historyAvailable = true;
  };
  OmpClient.prototype.history = async () => {
    throw new Error('history fixture failure');
  };
  await assert.rejects(host.request({ type: 'new' }), /history fixture failure/);
  assert.deepEqual(
    host.storedState!().sessions.map((session) => session.id),
    original,
  );
  assert.equal(host.status()!.sessionId, original[0]);
  assert.equal(host.status()!.connected, true);
});

test('active-session reconciliation clears a stale id without dropping records', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'omp-stale-session-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const sessions = [
    { id: 'kept', root: 'file:///workspace', label: 'Kept', turns: [] },
    { id: 'also-kept', root: 'file:///workspace', label: 'Also kept', turns: [] },
  ];
  await writeFile(
    path.join(directory, 'state.json'),
    JSON.stringify({ version: 1, sessions, changes: [], activeSessionId: 'missing' }),
  );
  const store = new StateStore(directory);
  await store.load();
  reconcileActiveSession(store.data);
  assert.equal(store.data.activeSessionId, undefined);
  assert.deepEqual(store.data.sessions, sessions);
});

test('session list labels empty chats honestly and marks them for picker filtering', () => {
  const data: StateStore['data'] = {
    version: 1,
    activeSessionId: 'active',
    sessions: [
      { id: 'active', root: 'file:///workspace', label: 'workspace', turns: [] },
      { id: 'abandoned', root: 'file:///workspace', label: 'workspace', turns: [] },
      {
        id: 'named',
        root: 'file:///workspace',
        label: 'workspace',
        title: 'Prepared chat',
        turns: [],
      },
      {
        id: 'used',
        root: 'file:///workspace',
        label: 'Used chat',
        turns: [{ id: 'turn', prompt: 'Prompt', status: 'completed', startedAt: 10, blocks: [] }],
      },
    ],
    changes: [],
  };
  const listed = sessionList(data);
  assert.deepEqual(listed.map((session) => session.id).sort(), [
    'abandoned',
    'active',
    'named',
    'used',
  ]);
  assert.equal(listed.find((session) => session.id === 'active')!.title, 'New Session');
  assert.equal(listed.find((session) => session.id === 'abandoned')!.empty, true);
  assert.equal(listed.find((session) => session.id === 'abandoned')!.attachments, 0);
  assert.equal(
    sessionList(data, (id) => (id === 'abandoned' ? 2 : 0)).find(
      (session) => session.id === 'abandoned',
    )!.attachments,
    2,
  );
  assert.equal(listed.find((session) => session.id === 'used')!.title, 'Used chat');
});

test('session metadata writes validate titles and owner IDs and roll back on persistence failure', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'omp-session-metadata-failure-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const store = new StateStore(directory, 1);
  store.data.sessions = [
    { id: 'original', label: 'Original', root: 'file:///workspace', turns: [] },
  ];
  const previous = store.data.sessions;
  store.data.activeSessionId = 'original';
  await assert.rejects(editSession(store, 'missing', 'archiveSession'), /no longer exists/);
  for (const title of ['', 'x'.repeat(201), 'line\nbreak'])
    await assert.rejects(editSession(store, 'original', 'renameSession', title));
  await assert.rejects(editSession(store, 'original', 'archiveSession'), /storage budget/);
  assert.equal(store.data.sessions, previous);
  assert.equal(store.data.activeSessionId, 'original');
  await assert.rejects(inspectSession(store, 'missing'), /no longer exists/);
  store.data.activeSessionId = undefined;
  await assert.rejects(inspectSession(store, 'original'), /storage budget/);
  assert.equal(store.data.activeSessionId, undefined);
  assert.equal(sessionList(store.data)[0]!.archived, false);
  store.data.sessions[0]!.turns.push({
    id: 'turn',
    prompt: 'Running',
    status: 'running',
    startedAt: 1,
    blocks: [],
  });
  await assert.rejects(editSession(store, 'original', 'archiveSession'), /operation to finish/);
});

test('session list reports last activity and pending-review line totals', () => {
  const data: StateStore['data'] = {
    version: 1,
    sessions: [
      {
        id: 'saved',
        root: 'file:///workspace',
        label: 'Saved',
        turns: [
          {
            id: 'turn',
            prompt: 'Prompt',
            status: 'completed',
            startedAt: 10,
            endedAt: 20,
            blocks: [],
          },
        ],
      },
    ],
    changes: [
      {
        id: 'change',
        sessionId: 'saved',
        path: '/workspace/file.ts',
        before: 'old\n',
        after: 'new\nlines\n',
        state: 'pending',
        updatedAt: 1,
      },
    ],
  };
  const listed = sessionList(data)[0]!;
  assert.equal(listed.lastActivityAt, 20);
  assert.equal(listed.pendingReview, true);
  assert.equal(listed.added, 2);
  assert.equal(listed.removed, 1);
});

test('conflict and identical records do not appear as actionable review totals', () => {
  const data: StateStore['data'] = {
    version: 1,
    sessions: [{ id: 'saved', root: 'file:///workspace', label: 'Saved', turns: [] }],
    changes: [
      {
        id: 'conflict',
        sessionId: 'saved',
        path: '/workspace/file.ts',
        before: 'old\n',
        after: 'new\n',
        state: 'conflict',
        updatedAt: 1,
      },
      {
        id: 'identical',
        sessionId: 'saved',
        path: '/workspace/same.ts',
        before: 'same\n',
        after: 'same\n',
        state: 'pending',
        updatedAt: 1,
      },
    ],
  };
  const listed = sessionList(data)[0]!;
  assert.equal(listed.pendingReview, false);
  assert.equal(listed.added, 0);
  assert.equal(listed.removed, 0);
});

function recalled(
  id: string,
  root: string,
  prompts: readonly { text: string; at: number }[],
): SavedSession {
  return {
    id,
    root,
    label: id,
    turns: prompts.map(({ text, at }, index): Turn => ({
      id: `${id}-${index}`,
      prompt: text,
      status: 'completed',
      startedAt: at,
      endedAt: at,
      blocks: [],
    })),
  };
}

test('prompt recall keeps same-root recents newest-first, deduplicated, and bounded', () => {
  const active = recalled('active', 'file:///workspace', [{ text: 'active prompt', at: 100 }]);
  const older = recalled('older', 'file:///workspace', [
    { text: 'oldest', at: 10 },
    { text: 'shared', at: 60 },
  ]);
  const newer = recalled('newer', 'file:///workspace', [
    { text: 'newest cross', at: 90 },
    { text: 'shared', at: 80 },
  ]);
  const elsewhere = recalled('elsewhere', 'file:///other', [{ text: 'leaked', at: 95 }]);
  assert.deepEqual(promptRecents([active, older, newer, elsewhere], active), [
    'newest cross',
    'shared',
    'oldest',
  ]);
  const many = recalled(
    'many',
    'file:///workspace',
    Array.from({ length: 60 }, (_, index) => ({ text: `prompt ${index}`, at: index + 1 })),
  );
  const bounded = promptRecents([active, many, elsewhere], active);
  assert.equal(bounded.length, PROMPT_HISTORY_LIMIT);
  assert.equal(bounded[0], 'prompt 59');
  assert.equal(bounded.at(-1), 'prompt 10');
  assert.deepEqual(promptRecents([active], active), []);
  assert.deepEqual(promptRecents([], undefined), []);
});

test('archiving pages full turns to a transcript and restore hydrates the pointer', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'omp-archive-spill-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const store = new StateStore(directory);
  await store.load();
  const turns: Turn[] = [0, 1, 2].map((index) => ({
    id: `turn-${index}`,
    prompt: `prompt ${index}`,
    status: 'completed',
    startedAt: index,
    endedAt: index + 1,
    blocks: [{ id: `block-${index}`, kind: 'text', text: `answer ${index}` }],
  }));
  store.data.sessions.push({
    id: 'archive-me',
    label: 'Archive me',
    root: 'file:///workspace',
    turns,
  });
  await store.save();
  await editSession(store, 'archive-me', 'archiveSession');
  const raw = JSON.parse(await readFile(path.join(directory, 'state.json'), 'utf8'));
  const saved = raw.sessions[0] as SavedSession;
  assert.equal(saved.turns.length, 0);
  assert.ok(saved.transcript);
  assert.deepEqual(
    JSON.parse(await readFile(path.join(directory, 'transcripts', saved.transcript!.file), 'utf8')),
    turns,
  );
  const reopened = new StateStore(directory);
  await reopened.load();
  assert.equal(reopened.data.sessions[0]!.turns.length, 0);
  await reopened.hydrate(reopened.data.sessions[0]);
  await editSession(reopened, 'archive-me', 'restoreSession');
  assert.deepEqual(reopened.data.sessions[0]!.turns, turns);
});

test('state budget evicts the oldest unpinned archive and keeps protected sessions', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'omp-state-evict-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const store = new StateStore(directory, 1100);
  const attachment = 'c'.repeat(64) + '.txt';
  const old: SavedSession = {
    id: 'old',
    label: 'o'.repeat(300),
    root: 'file:///workspace',
    turns: [
      {
        id: 'old-turn',
        prompt: 'old',
        status: 'completed' as const,
        startedAt: 1,
        blocks: [],
        attachments: [
          {
            label: 'old',
            uri: 'file:///workspace/old.txt',
            text: 'old',
            artifact: {
              id: attachment,
              kind: 'text' as const,
              mimeType: 'text/plain',
              bytes: 4,
            },
          },
        ],
      },
    ],
    archivedAt: 1,
  };
  store.data.sessions.push(
    { id: 'active', label: 'a'.repeat(300), root: 'file:///workspace', turns: [] },
    old,
    {
      id: 'pinned',
      label: 'p'.repeat(300),
      root: 'file:///workspace',
      turns: [],
      archivedAt: 2,
      pinnedAt: 1,
    },
  );
  await mkdir(path.join(directory, 'attachments'), { recursive: true });
  await writeFile(path.join(directory, 'attachments', attachment), 'old');
  await store.save();
  assert.ok(old.transcript);
  await assert.rejects(stat(path.join(directory, 'transcripts', old.transcript!.file)), {
    code: 'ENOENT',
  });
  await assert.rejects(stat(path.join(directory, 'attachments', attachment)), { code: 'ENOENT' });
  assert.deepEqual(
    store.data.sessions.map((session) => session.id),
    ['active', 'pinned'],
  );
  const reopened = new StateStore(store.directory);
  await reopened.load();
  assert.deepEqual(
    reopened.data.sessions.map((session) => session.id),
    ['active', 'pinned'],
  );
});

test('removeSession deletes only archived unpinned payloads and shared attachments', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'omp-archive-remove-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const store = new StateStore(directory);
  await store.load();
  for (const name of ['transcripts', 'omp-sessions', 'attachments'])
    await mkdir(path.join(directory, name));
  const artifact = (character: string) => `${character.repeat(64)}.txt`;
  const shared = artifact('a');
  const unique = artifact('b');
  const attachment = (id: string) => ({
    label: id,
    uri: `file:///${id}`,
    text: '',
    artifact: { id, kind: 'text' as const, mimeType: 'text/plain', bytes: 4 },
  });
  const turn = (prompt: string, ids: string[]): Turn => ({
    id: `${prompt}-turn`,
    prompt,
    status: 'completed',
    startedAt: 1,
    blocks: [],
    attachments: ids.map(attachment),
  });
  store.data.sessions.push(
    {
      id: 'kept',
      label: 'Kept',
      root: 'file:///workspace',
      turns: [turn('kept', [shared])],
    },
    {
      id: 'remove',
      label: 'Remove',
      root: 'file:///workspace',
      archivedAt: 1,
      sessionFile: 'remove.jsonl',
      transcript: { file: 'remove.json', turns: 1, bytes: 2 },
      turns: [{ ...turn('remove', [unique, shared]), attachment: attachment(unique) }],
    },
    {
      id: 'pinned',
      label: 'Pinned',
      root: 'file:///workspace',
      archivedAt: 2,
      pinnedAt: 1,
      turns: [],
    },
  );
  store.data.changes.push({
    id: 'review',
    sessionId: 'remove',
    path: '/workspace/file.txt',
    before: '',
    after: 'x',
    state: 'pending',
    updatedAt: 1,
  });
  await store.save();
  const transcript = store.data.sessions.find((session) => session.id === 'remove')!.transcript!;
  await writeFile(path.join(directory, 'transcripts', transcript.file), '[]');
  await writeFile(path.join(directory, 'omp-sessions', 'remove.jsonl'), 'native');
  await writeFile(path.join(directory, 'attachments', unique), 'unique');
  await writeFile(path.join(directory, 'attachments', shared), 'shared');
  await assert.rejects(removeSession(store, 'kept'), /Only archived/);
  await assert.rejects(removeSession(store, 'remove', ['remove']), /protected/);
  assert.equal((await removeSession(store, 'pinned')).id, 'pinned');
  assert.equal((await removeSession(store, 'remove')).id, 'remove');
  await assert.rejects(stat(path.join(directory, 'transcripts', transcript.file)), {
    code: 'ENOENT',
  });
  await assert.rejects(stat(path.join(directory, 'omp-sessions', 'remove.jsonl')), {
    code: 'ENOENT',
  });
  await assert.rejects(stat(path.join(directory, 'attachments', unique)), { code: 'ENOENT' });
  assert.equal(await readFile(path.join(directory, 'attachments', shared), 'utf8'), 'shared');
  assert.deepEqual(store.data.changes, []);
  await assert.rejects(removeSession(store, 'missing'), /no longer exists/);
});
