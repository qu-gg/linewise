import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile, utimes, truncate, stat } from 'node:fs/promises';
import path from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import { setup } from './extension-setup.js';
import { fixture, Uri } from './vscode-fixture.js';
import { transport } from './acp-fixture.js';

async function sessions(context: import('node:test').TestContext) {
  const host = await setup(context);
  transport.nextSessionId = 'old';
  await host.request({ type: 'new' });
  await host.request({ type: 'prompt', text: 'Old session' });
  await host.request({ type: 'disconnect' });
  transport.nextSessionId = 'active';
  await host.request({ type: 'new' });
  return host;
}

type SeededHandoff = {
  summary: string;
  details: { fromSessionId: string; fromLabel: string; createdAt: number };
};

async function handoffHost(context: import('node:test').TestContext, seedError?: Error) {
  const host = await setup(context);
  transport.nextSessionId = 'source';
  transport.historyAvailable = true;
  let handoffRan = false;
  transport.history = async (_operation, sessionId) => ({
    sessionId: sessionId ?? 'source',
    fileName: `prefix_${sessionId ?? 'source'}.jsonl`,
    leafId: handoffRan && sessionId === 'source' ? 'compaction' : null,
    entries:
      handoffRan && sessionId === 'source'
        ? [{ id: 'compaction', parentId: null, type: 'compaction', method: 'handoff' }]
        : [],
  });
  await host.request({ type: 'new' });
  const source = host.status()!.sessionId!;
  const sourceLabel = host.storedState!().sessions.find((saved) => saved.id === source)!.label;
  const client = transport.client!;
  await client.handlers.update({
    sessionId: client.sessionId,
    update: {
      sessionUpdate: 'available_commands_update',
      availableCommands: [{ name: 'handoff', description: 'Handoff' }],
    },
  });
  const file = path.join(host.storage, 'omp-sessions', `prefix_${source}.jsonl`);
  await writeFile(file, '');
  await truncate(file, 128 * 1024 * 1024);
  const prompts: string[] = [];
  let seeded: SeededHandoff | undefined;
  transport.onPrompt = async (blocks) => {
    const text = blocks[0]?.type === 'text' ? blocks[0].text : '';
    prompts.push(text);
    if (text === '/handoff') handoffRan = true;
  };
  transport.handoffSummary = async () => ({
    entryId: 'compaction',
    method: 'handoff',
    summary: '## Goal\nContinue the task.',
  });
  transport.seedHandoff = seedError
    ? async () => {
        throw seedError;
      }
    : async (summary, details) => {
        seeded = { summary, details };
      };
  return { host, source, sourceLabel, prompts, seeded: () => seeded };
}

test('failed fresh New Session preserves a persisted active session without a live controller', async (context) => {
  const host = await setup(context, undefined, {
    version: 1,
    sessions: [{ id: 'saved', root: 'file:///workspace', label: 'workspace', turns: [] }],
    changes: [],
    activeSessionId: 'saved',
  });
  transport.configError = new Error('missing runtime');
  await assert.rejects(host.request({ type: 'new' }), /missing runtime/);
  assert.equal(host.storedState!().activeSessionId, 'saved');
});

test('storage export and deletion require confirmation and preserve the active session', async (context) => {
  const host = await sessions(context);
  fixture.saveFile = Uri.file(path.join(host.storage, 'private-export.json'));
  await fixture.commands.get('omp.exportSession')!();
  await assert.rejects(readFile(fixture.saveFile.fsPath), { code: 'ENOENT' });
  fixture.approval = 'Continue';
  await fixture.commands.get('omp.exportSession')!();
  assert.equal(JSON.parse(await readFile(fixture.saveFile.fsPath, 'utf8')).session.id, 'old');
  fixture.approval = undefined;
  await fixture.commands.get('omp.deleteSession')!();
  assert.equal(host.storedState!().sessions.length, 2);
  fixture.approval = 'Continue';
  await fixture.commands.get('omp.deleteSession')!();
  assert.deepEqual(
    host.storedState!().sessions.map((saved) => saved.id),
    ['active'],
  );
  assert.deepEqual(host.status()!.sessionIds, ['active']);
  await fixture.commands.get('omp.deleteSession')!();
  assert.equal(host.storedState!().sessions.length, 1);
});

test('storage confirmation owns the host until cancel and cannot overlap a new session', async (context) => {
  const host = await sessions(context);
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  fixture.onWarning = async () => {
    entered();
    await released;
    return undefined;
  };
  const deleting = fixture.commands.get('omp.deleteSession')!();
  await started;
  await fixture.commands.get('omp.newSession')!();
  assert.match(host.status()!.error, /current operation/);
  release();
  await deleting;
  assert.equal(host.storedState!().sessions.length, 2);
  assert.equal(host.status()!.busy, false);
});

test('orphan cleanup confirms only aged unreferenced artifacts and retention never silently runs', async (context) => {
  const host = await setup(context);
  const directory = path.join(host.storage, 'omp-sessions');
  await mkdir(directory, { recursive: true });
  const orphan = path.join(directory, 'orphan.jsonl');
  await writeFile(orphan, 'orphan');
  await utimes(orphan, new Date(0), new Date(0));
  await fixture.commands.get('omp.cleanupStorage')!();
  assert.equal(await readFile(orphan, 'utf8'), 'orphan');
  fixture.approval = 'Continue';
  await fixture.commands.get('omp.cleanupStorage')!();
  await assert.rejects(readFile(orphan), { code: 'ENOENT' });
  await fixture.commands.get('omp.cleanupStorage')!();
  await fixture.commands.get('omp.applyRetention')!();
  assert.equal(host.storedState!().sessions.length, 0);
});

test('native budget failure never reaches the provider or loses operation ownership', async (context) => {
  const host = await setup(context);
  await host.request({ type: 'new' });
  const client = transport.client!;
  client.historyAvailable = true;
  await client.handlers.update({
    sessionId: client.sessionId,
    update: {
      sessionUpdate: 'available_commands_update',
      availableCommands: [{ name: 'handoff', description: 'Handoff' }],
    },
  });
  const file = path.join(host.storage, 'omp-sessions', `prefix_${host.status()!.sessionId}.jsonl`);
  await writeFile(file, '');
  await truncate(file, 128 * 1024 * 1024);
  let sent = 0;
  transport.onPrompt = async () => {
    sent++;
  };
  await assert.rejects(host.request({ type: 'prompt', text: 'must not send' }), /128 MB.*budget/);
  await tick();
  await tick();
  assert.deepEqual(fixture.warnings.at(-1)!.choices, [
    'Continue in New Session',
    'Export Session',
    'New Session',
  ]);
  assert.equal(sent, 0);
  assert.equal(host.status()!.busy, false);
  assert.equal(host.status()!.turns.length, 0);
  assert.equal(
    fixture.messages.some(
      (message) =>
        (message as { type?: string; text?: string }).type === 'draft' &&
        (message as { text?: string }).text === 'must not send',
    ),
    true,
  );
  assert.equal((await stat(file)).size, 128 * 1024 * 1024);
});

test('cancel during native budget preflight cancels before the provider', async (context) => {
  const host = await setup(context);
  await host.request({ type: 'new' });
  let sent = 0;
  transport.onPrompt = async () => {
    sent++;
  };
  const pending = host.request({ type: 'prompt', text: 'cancel before budget check' });
  await host.request({ type: 'cancel' });
  await pending;
  assert.equal(sent, 0);
  assert.equal(host.status()!.turns.at(-1)!.status, 'cancelled');
});

test('retired host maintenance cannot borrow replacement-host ownership', async (context) => {
  const old = await sessions(context);
  const command = fixture.commands.get('omp.deleteSession')!;
  const before = await readFile(path.join(old.storage, 'state.json'), 'utf8');
  const { deactivate } = await import('../extension.js');
  await deactivate();
  const replacement = await setup(context);
  fixture.approval = 'Continue';
  await command();
  assert.equal(await readFile(path.join(old.storage, 'state.json'), 'utf8'), before);
  assert.equal(replacement.status()!.error, '');
  assert.equal(replacement.status()!.sessionIds.length, 0);
});

test('archived removal routes through the host window and deletes the selected session', async (context) => {
  const host = await setup(context, undefined, {
    version: 1,
    sessions: [
      { id: 'archived', root: 'file:///workspace', label: 'Old', archivedAt: 1, turns: [] },
    ],
    changes: [],
    activeSessionId: undefined,
  });
  await host.request({ type: 'removeSession', id: 'archived' });
  assert.deepEqual(host.storedState!().sessions, []);
  assert.equal(host.status()!.error, '');
});

test('native budget setting controls admission and reports the configured size', async (context) => {
  const host = await setup(context);
  fixture.configuration.set('omp.storage.maximumNativeSessionMiB', 32);
  await host.request({ type: 'new' });
  const file = path.join(host.storage, 'omp-sessions', `prefix_${host.status()!.sessionId}.jsonl`);
  await writeFile(file, '');
  await truncate(file, 32 * 1024 * 1024);
  await assert.rejects(host.request({ type: 'prompt', text: 'blocked at 32' }), /32 MB.*budget/);
  await tick();
  await tick();
  assert.match(fixture.warnings.at(-1)!.message, /32 MB/);
  fixture.configuration.set('omp.storage.maximumNativeSessionMiB', 64);
  let sent = 0;
  transport.onPrompt = async () => {
    sent++;
  };
  await host.request({ type: 'prompt', text: 'allowed at 64' });
  assert.equal(sent, 1);
});

test('native handoff seeds a new session and restores the refused draft', async (context) => {
  const { host, source, sourceLabel, prompts, seeded } = await handoffHost(context);
  const noteUri = Uri.file(path.join(host.root, 'note.txt')).toString();
  await host.attachSnapshots!([
    { kind: 'file', label: 'note.txt', uri: noteUri, text: 'attached context' },
  ]);
  fixture.approval = 'Continue in New Session';
  transport.nextSessionId = 'continued';
  await assert.rejects(host.request({ type: 'prompt', text: 'Continue task' }), /storage budget/);
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (
      host.status()!.sessionId === 'continued' &&
      fixture.messages.some(
        (message) =>
          (message as { type?: string; text?: string }).type === 'draft' &&
          (message as { text?: string }).text === 'Continue task',
      )
    )
      break;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(host.status()!.error, '');
  assert.equal(host.status()!.sessionId, 'continued');
  assert.deepEqual(prompts, ['/handoff']);
  const handoff = seeded();
  assert.ok(handoff);
  assert.equal(handoff.summary, '## Goal\nContinue the task.');
  assert.equal(handoff.details.fromSessionId, source);
  assert.equal(handoff.details.fromLabel, sourceLabel);
  assert.ok(handoff.details.createdAt > 0);
  const state = host.storedState!();
  const old = state.sessions.find((saved) => saved.id === source)!;
  const fresh = state.sessions.find((saved) => saved.id === 'continued')!;
  assert.equal(old.turns.at(-1)!.prompt, '/handoff');
  assert.equal(fresh.turns.length, 0);
  assert.equal(fresh.handoff?.fromSessionId, source);
  assert.equal(fresh.label, `${sourceLabel} (continued)`);
  assert.equal(host.status()!.session, `${sourceLabel} (continued)`);
  assert.equal(host.status()!.attachments.length, 1);
  assert.equal(host.status()!.attachments[0]!.label, 'note.txt');
});

test('failed handoff seed rolls back the new session and restores the source draft', async (context) => {
  const { host, source } = await handoffHost(context, new Error('seed failed'));
  fixture.approval = 'Continue in New Session';
  transport.nextSessionId = 'failed-fresh';
  await assert.rejects(host.request({ type: 'prompt', text: 'Keep draft' }), /storage budget/);
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (
      host.status()!.error.includes('seed failed') &&
      fixture.messages.some(
        (message) =>
          (message as { type?: string; text?: string }).type === 'draft' &&
          (message as { text?: string }).text === 'Keep draft',
      )
    )
      break;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(host.status()!.sessionId, source);
  assert.match(host.status()!.error, /seed failed/);
  assert.equal(host.storedState!().sessions.length, 1);
  assert.equal(
    host.storedState!().sessions.some((saved) => saved.id === 'failed-fresh'),
    false,
  );
});
