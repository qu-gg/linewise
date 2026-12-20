import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { StateStore, type Turn } from '../state.js';

test('failed session updates roll back review changes with sessions and owner', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'vs-omp-state-rollback-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const store = new StateStore(directory, 1);
  store.data.sessions = [
    { id: 'keep', root: '', label: 'Keep', turns: [] },
    { id: 'archived', root: '', label: 'Archived', archivedAt: 1, turns: [] },
  ];
  store.data.activeSessionId = 'keep';
  const change = {
    id: 'review',
    sessionId: 'archived',
    path: '/workspace/file.txt',
    before: 'before',
    after: 'after',
    state: 'pending' as const,
    updatedAt: 1,
  };
  store.data.changes = [change];
  await assert.rejects(
    store.updateSessions((data) => {
      data.changes = data.changes.filter((current) => current.sessionId !== 'archived');
      return data.sessions.filter((saved) => saved.id !== 'archived');
    }),
    /storage budget/,
  );
  assert.deepEqual(
    store.data.sessions.map((saved) => saved.id),
    ['keep', 'archived'],
  );
  assert.equal(store.data.activeSessionId, 'keep');
  assert.deepEqual(store.data.changes, [change]);
});

test('a shrink commit remains possible after a rejected over-budget growth', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'vs-omp-state-shrink-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const store = new StateStore(directory, 350);
  await store.load();
  store.data.sessions.push({ id: 's', root: '', label: 'x', turns: [] });
  await store.save();
  store.data.sessions[0]!.label = 'x'.repeat(400);
  await assert.rejects(store.save(), /storage budget/);
  assert.equal(store.data.sessions[0]!.label.length, 400);
  store.data.sessions[0]!.label = 'x'.repeat(340);
  await store.save();
  const reopened = new StateStore(directory);
  await reopened.load();
  assert.equal(reopened.data.sessions[0]!.label.length, 340);
});

test('hydrated protected sessions spill to zero turns without losing paged history', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'vs-omp-state-hydrate-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const limit = 32 * 1024;
  const store = new StateStore(directory, limit);
  await store.load();
  const turns: Turn[] = Array.from({ length: 12 }, (_, index) => ({
    id: `turn-${index}`,
    prompt: `prompt ${index}`,
    status: 'completed',
    startedAt: index,
    endedAt: index + 1,
    blocks: [{ id: `block-${index}`, kind: 'text', text: 'x'.repeat(64 * 1024) }],
  }));
  store.data.sessions.push(
    { id: 'other', root: '', label: 'Other', turns: [] },
    { id: 'big', root: '', label: 'Big', turns },
  );
  store.data.activeSessionId = 'other';
  await store.save();
  const reopened = new StateStore(directory, limit);
  await reopened.load();
  const big = reopened.data.sessions.find((saved) => saved.id === 'big')!;
  assert.equal(big.turns.length, 0);
  assert.ok(big.transcript);
  await reopened.hydrate(big);
  assert.equal(big.turns.length, 12);
  await reopened.updateSessions((data) => {
    data.activeSessionId = 'big';
    return data.sessions;
  });
  const indexed = JSON.parse(await readFile(path.join(directory, 'state.json'), 'utf8'));
  const persisted = indexed.sessions.find((saved: { id: string }) => saved.id === 'big');
  assert.equal(persisted.turns.length, 0);
  assert.ok(persisted.transcript);
  const again = new StateStore(directory, limit);
  await again.load();
  const saved = again.data.sessions.find((candidate) => candidate.id === 'big')!;
  await again.hydrate(saved);
  assert.deepEqual(saved.turns, turns);
});

test('large review payloads and inline images offload to private artifacts and restore exactly', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'vs-omp-state-payloads-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const store = new StateStore(directory);
  await store.load();
  const imageBytes = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    Buffer.alloc(40 * 1024, 7),
  ]);
  const image = { mimeType: 'image/png' as const, data: imageBytes.toString('base64') };
  const largeBefore = 'before-😀-'.repeat(20_000);
  const largeAfter = 'after-😀-'.repeat(220_000);
  store.data.sessions.push({
    id: 'owner',
    root: '',
    label: 'Owner',
    turns: [
      {
        id: 'turn',
        prompt: 'prompt',
        status: 'completed',
        startedAt: 1,
        blocks: [{ id: 'img', kind: 'image', text: '', image }],
      },
    ],
  });
  store.data.changes.push({
    id: 'large',
    sessionId: 'owner',
    path: '/workspace/file',
    before: largeBefore,
    after: largeAfter,
    applied: largeAfter,
    suggestion: largeAfter,
    intermediate: largeBefore,
    state: 'pending',
    updatedAt: 1,
    destination: { path: '/workspace/renamed', before: null, after: largeAfter },
    hunkIntent: { before: largeBefore, after: largeAfter, hunkIds: [] },
  });
  await store.save();
  const rawText = await readFile(path.join(directory, 'state.json'), 'utf8');
  assert.ok(Buffer.byteLength(rawText) < 100_000);
  const raw = JSON.parse(rawText);
  assert.ok(Array.isArray(raw.changes[0].before.chunks));
  assert.ok(raw.changes[0].after.chunks.length >= 2);
  assert.equal(raw.changes[0].applied.chunks.length, raw.changes[0].after.chunks.length);
  assert.equal(raw.sessions[0].turns[0].blocks[0].image.data, undefined);
  assert.equal(raw.sessions[0].turns[0].blocks[0].image.artifact.kind, 'image');
  assert.ok(!rawText.includes('before-'));
  const reopened = new StateStore(directory);
  await reopened.load();
  assert.deepEqual(reopened.data.changes, store.data.changes);
  assert.deepEqual(reopened.data.sessions, store.data.sessions);
  const payloadsBefore = await readdir(path.join(directory, 'state-payloads'));
  assert.ok(payloadsBefore.length >= 3);
  reopened.data.changes = [];
  await reopened.save();
  const payloadsAfter = await readdir(path.join(directory, 'state-payloads'));
  assert.equal(payloadsAfter.length, 1);
  assert.ok(payloadsAfter[0]!.endsWith('.png'));
});
