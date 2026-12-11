import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { StateStore } from '../state.js';
import { sessionList } from '../sessions.js';
import { StorageMaintenance } from '../retention.js';
import { setup } from './extension-setup.js';
import { fixture } from './vscode-fixture.js';
import { transport } from './acp-fixture.js';
import { OMP_TESTED_VERSION } from '../omp-version.js';

async function storage(context: TestContext) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'omp-compatibility-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  return new StateStore(directory);
}

const legacy = {
  version: 1,
  activeSessionId: 'original',
  sessions: [
    {
      id: 'original',
      root: 'file:///workspace',
      label: 'Legacy',
      turns: [
        {
          id: 'legacy-turn',
          prompt: 'Original prompt',
          status: 'running',
          startedAt: 1,
          attachment: {
            label: 'Original snapshot',
            uri: 'file:///workspace/file.txt',
            text: 'snapshot\r\n',
          },
          blocks: [{ id: 'answer', kind: 'text', text: 'original answer' }],
        },
      ],
    },
  ],
  changes: [
    {
      id: 'pending',
      sessionId: 'original',
      path: '/workspace/file.txt',
      before: 'before\r\n',
      after: 'after\r\n',
      state: 'pending',
      updatedAt: 1,
    },
  ],
};

test('legacy v1 roundtrip preserves review images and attachment aliases without inventing history', async (context) => {
  const store = await storage(context);
  await writeFile(path.join(store.directory, 'state.json'), JSON.stringify(legacy), {
    mode: 0o600,
  });
  await store.load();
  const expected = structuredClone(legacy);
  expected.sessions[0]!.turns[0]!.status = 'cancelled';
  (expected as { archivePolicyStartedAt?: number }).archivePolicyStartedAt =
    store.data.archivePolicyStartedAt;
  assert.deepEqual(store.data, expected);
  await store.save();
  await store.load();
  assert.deepEqual(store.data, expected);
  await assert.rejects(new StorageMaintenance(store).orphans(), /ownership is ambiguous/);
});

for (const version of [0, 2])
  test(`unsupported state version ${version} refuses non-destructively`, async (context) => {
    const store = await storage(context);
    const target = path.join(store.directory, 'state.json');
    const source = JSON.stringify({ ...legacy, version });
    await writeFile(target, source);
    await assert.rejects(store.load(), /not been overwritten/);
    assert.equal(await readFile(target, 'utf8'), source);
    assert.deepEqual(await readdir(store.directory), ['state.json']);
  });

test('5000-turn persistence, inspection and export remain bounded on the supported local host', async (context) => {
  const store = await storage(context);
  await store.load();
  for (let session = 0; session < 10; session++)
    store.data.sessions.push({
      id: `session-${session}`,
      label: `Session ${session}`,
      root: 'file:///workspace',
      turns: Array.from({ length: 500 }, (_, index) => ({
        id: `turn-${index}`,
        prompt: `Prompt ${index}`,
        startedAt: index,
        status: 'completed',
        blocks: [{ id: `answer-${index}`, kind: 'text', text: 'x'.repeat(2048) }],
      })),
    });
  const started = performance.now();
  await store.save();
  const saved = performance.now();
  await store.load();
  const loaded = performance.now();
  const service = new StorageMaintenance(store);
  const report = await service.inspect();
  const inspected = performance.now();
  const destination = path.join(store.directory, 'inspection-export.json');
  await service.exportSession('session-0', destination);
  const exported = performance.now();
  assert.equal(report.sessionCount, 10);
  assert.equal(report.turnCount, 5000);
  assert.ok(report.serializedStateBytes < 2 * 1024 * 1024);
  assert.ok((await stat(path.join(store.directory, 'state.json'))).size < 2 * 1024 * 1024);
  assert.equal(JSON.parse(await readFile(destination, 'utf8')).session.turns.length, 500);
  assert.equal(report.automaticDeletion, false);
  const timings = {
    saveMs: saved - started,
    loadMs: loaded - saved,
    inspectMs: inspected - loaded,
    exportMs: exported - inspected,
  };
  for (const milliseconds of Object.values(timings))
    assert.ok(milliseconds < 10000, 'Local scale smoke budget exceeded');
  context.diagnostic(
    JSON.stringify({ turns: report.turnCount, bytes: report.serializedStateBytes, ...timings }),
  );
});

test('missing, invalid and truncated split transcripts refuse without inventing history', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'omp-omp-transcripts-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const store = new StateStore(directory);
  await store.load();
  store.data.sessions.push({
    id: 'broken',
    root: 'file:///workspace',
    label: 'Broken',
    turns: Array.from({ length: 40 }, (_, index) => ({
      id: `turn-${index}`,
      prompt: `Prompt ${index}`,
      startedAt: index,
      status: 'completed' as const,
      blocks: [],
    })),
  });
  await store.save();
  const indexed = JSON.parse(await readFile(path.join(directory, 'state.json'), 'utf8'));
  const transcript = path.join(directory, 'transcripts', indexed.sessions[0].transcript.file);

  const reopened = () => new StateStore(directory);
  await rm(transcript);
  await assert.rejects(reopened().hydrate(indexed.sessions[0]), /unavailable/);
  await writeFile(transcript, '{broken');
  await assert.rejects(reopened().hydrate(indexed.sessions[0]), /invalid/);
  const short = indexed.sessions[0].turns;
  await writeFile(transcript, JSON.stringify(short));
  await assert.rejects(reopened().hydrate(indexed.sessions[0]), /incomplete/);
});

test('a hydrated transcript that fits the recent window clears its split file', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'omp-omp-transcript-clear-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const store = new StateStore(directory);
  await store.load();
  store.data.sessions.push({
    id: 'clear',
    root: 'file:///workspace',
    label: 'Clear',
    turns: Array.from({ length: 33 }, (_, index) => ({
      id: `turn-${index}`,
      prompt: `Prompt ${index}`,
      startedAt: index,
      status: 'completed' as const,
      blocks: [],
    })),
  });
  await store.save();
  const indexed = JSON.parse(await readFile(path.join(directory, 'state.json'), 'utf8'));
  const transcript = path.join(directory, 'transcripts', indexed.sessions[0].transcript.file);
  const reopened = new StateStore(directory);
  await reopened.load();
  await reopened.hydrate(reopened.data.sessions[0]);
  reopened.data.sessions[0]!.turns = reopened.data.sessions[0]!.turns.slice(0, 32);
  await reopened.save();
  const rewritten = JSON.parse(await readFile(path.join(directory, 'state.json'), 'utf8'));
  assert.equal(rewritten.sessions[0].transcript, undefined);
  await assert.rejects(readFile(transcript), { code: 'ENOENT' });
});

test('a 100-session store starts without hydrating every transcript', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'omp-omp-100-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const store = new StateStore(directory);
  await store.load();
  for (let session = 0; session < 100; session++)
    store.data.sessions.push({
      id: `session-${session}`,
      root: 'file:///workspace',
      label: `Session ${session}`,
      turns: Array.from({ length: 40 }, (_, index) => ({
        id: `turn-${index}`,
        prompt: `Prompt ${index}`,
        startedAt: index,
        status: 'completed' as const,
        blocks: [],
      })),
    });
  store.data.activeSessionId = 'session-50';
  await store.save();

  const reopened = new StateStore(directory);
  await reopened.load();
  assert.equal(reopened.data.sessions.length, 100);
  assert.equal(reopened.data.sessions[50]!.turns.length, 40);
  assert.equal(reopened.data.sessions[49]!.turns.length, 32);
  assert.equal(reopened.data.sessions[49]!.turnCount, 40);
  assert.ok((await stat(path.join(directory, 'state.json'))).size < 2 * 1024 * 1024);
});

test('split persistence keeps only a bounded recent window in state and pages older turns on demand', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'omp-omp-split-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const store = new StateStore(directory);
  await store.load();
  const turns = Array.from({ length: 60 }, (_, index) => ({
    id: `turn-${index}`,
    prompt: `Prompt ${index}`,
    startedAt: index,
    endedAt: index + 1,
    status: 'completed' as const,
    blocks: [{ id: `answer-${index}`, kind: 'text' as const, text: 'x'.repeat(128) }],
  }));
  store.data.sessions.push({
    id: 'split',
    root: 'file:///workspace',
    label: 'Split',
    turns,
  });
  await store.save();

  const indexed = JSON.parse(await readFile(path.join(directory, 'state.json'), 'utf8'));
  assert.equal(indexed.sessions[0].turns.length, 32);
  assert.equal(indexed.sessions[0].turnCount, 60);
  assert.equal(indexed.sessions[0].transcript.turns, 60);
  const transcript = path.join(directory, 'transcripts', indexed.sessions[0].transcript.file);
  assert.equal(JSON.parse(await readFile(transcript, 'utf8')).length, 60);

  const reopened = new StateStore(directory);
  await reopened.load();
  assert.equal(reopened.data.sessions[0]!.turns.length, 32);
  assert.equal(reopened.data.sessions[0]!.turnCount, 60);
  assert.equal(sessionList(reopened.data)[0]!.turns, 60);
  await reopened.hydrate(reopened.data.sessions[0]);
  assert.equal(reopened.data.sessions[0]!.turns.length, 60);
  assert.equal(reopened.data.sessions[0]!.turns[0]!.prompt, 'Prompt 0');

  await reopened.save();
  const rewritten = JSON.parse(await readFile(path.join(directory, 'state.json'), 'utf8'));
  assert.equal(rewritten.sessions[0].turns.length, 32);
  assert.equal(JSON.parse(await readFile(transcript, 'utf8')).length, 60);
});

test('runtime probe pins supported OMP and host routes session selection and advertised context commands', async (context) => {
  const host = await setup(context);
  await fixture.commands.get('omp.preflight')!();
  assert.ok(fixture.logs.some((message) => message.includes(`Runtime: ${OMP_TESTED_VERSION}`)));
  transport.version = '19.0.0';
  await fixture.commands.get('omp.preflight')!();
  assert.match(host.status()!.error, /or newer \d+\.x is required/);
  transport.version = OMP_TESTED_VERSION;
  await host.request({ type: 'new' });
  const id = host.status()!.sessionId;
  await host.request({ type: 'sessions' });
  assert.equal(host.status()!.sessionId, id);
  await host.request({ type: 'permissions', mode: 'ask' });
  assert.equal(host.status()!.permissions, 'ask');
  await host.request({ type: 'permissions', mode: 'rules' });
  assert.equal(host.status()!.permissions, 'rules');
  await assert.rejects(host.request({ type: 'terminals' }), /No active prompt owns/);
  await transport.client!.handlers.update({
    sessionId: transport.client!.sessionId,
    update: {
      sessionUpdate: 'available_commands_update',
      availableCommands: [{ name: 'context', description: 'Inspect context' }],
    },
  });
  let prompt = '';
  transport.onPrompt = async (blocks) => {
    prompt = JSON.stringify(blocks);
  };
  await host.request({ type: 'inspectContext' });
  assert.match(prompt, /\/context/);
  assert.equal(host.status()!.busy, false);
});

test('workspace-root changes cancel the active prompt before accepting more host work', async (context) => {
  const host = await setup(context);
  await host.request({ type: 'connect' });
  let release!: () => void;
  let entered!: () => void;
  let cancellations = 0;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  transport.onPrompt = async () => {
    await new Promise<void>((resolve) => {
      release = resolve;
      entered();
    });
  };
  transport.onCancel = () => {
    cancellations++;
    release();
  };
  const pending = host.request({ type: 'prompt', text: 'Wait for root transition' });
  await started;
  try {
    fixture.roots = [];
    for (const listener of fixture.rootListeners) await listener();
    assert.equal(cancellations, 1);
    await pending;
    assert.equal(host.status()!.busy, false);
    assert.equal(host.status()!.turns.at(-1)!.status, 'cancelled');
    await assert.rejects(
      host.request({ type: 'prompt', text: 'No root' }),
      /trusted workspace root is no longer available/,
    );
  } finally {
    release();
    await pending;
  }
});
