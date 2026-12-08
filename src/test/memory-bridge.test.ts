import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import installMemoryBridge, {
  dispatchMemory,
  listLocalFiles,
  normalizeStatus,
  type MemoryBridgeApi,
  type MemoryContext,
  type MemoryHost,
} from '../memory-bridge.js';
import { memoryResponseSchema, type MemoryItem, type MemoryRequest } from '../memory-protocol.js';

const sessionId = 'session-1';

function makeContext(overrides: Partial<MemoryContext> = {}): MemoryContext {
  return {
    cwd: '/project',
    isIdle: () => true,
    sessionManager: { getSessionId: () => sessionId },
    memory: {
      status: async () => ({
        backend: 'mnemopi',
        active: true,
        writable: true,
        searchable: true,
        scope: 'per-project',
        workingCount: 1,
        episodicCount: 2,
        database: '/private/mnemopi.db',
      }),
      search: async () => ({
        items: [
          {
            id: 'abc123def456',
            content: 'first memory',
            source: 'coding-agent-retain',
            timestamp: '2026-12-07T00:00:00Z',
            score: 0.9,
          },
          { id: '', content: 'dropped' },
        ],
      }),
    },
    ...overrides,
  };
}

const row: MemoryItem = {
  id: 'abc123def456',
  content: 'full memory row',
  source: 'coding-agent-retain',
  timestamp: '2026-12-07T00:00:00Z',
  importance: 0.75,
  veracity: 'tool',
  memoryType: 'fact',
  sessionId: 'native-session',
  bank: 'project-bank',
  store: 'working',
};

function host(overrides: Partial<MemoryHost> = {}): MemoryHost {
  const state = {
    getScopedMemory: (id: string) =>
      id === row.id ? { row, bank: row.bank!, store: row.store } : null,
    editScopedMemory: (op: 'forget' | 'invalidate', id: string) =>
      id === row.id
        ? { status: op === 'forget' ? 'deleted' : 'invalidated', bank: row.bank, store: row.store }
        : { status: 'not_found' },
  };
  return {
    agentDir: () => '/agent',
    liveSession: async () => ({ getMnemopiSessionState: () => state }),
    ...overrides,
  };
}

function request(body: Record<string, unknown>): MemoryRequest {
  return { id: randomUUID(), sessionId, ...body } as MemoryRequest;
}

test('memory status strips the database path and reports backend state', () => {
  assert.deepEqual(
    normalizeStatus({
      backend: 'mnemopi',
      active: true,
      writable: true,
      searchable: true,
      database: '/x',
    }),
    {
      backend: 'mnemopi',
      active: true,
      writable: true,
      searchable: true,
    },
  );
  assert.equal(normalizeStatus({ backend: 'off' }).active, false);
});

test('memory bridge searches, inspects, and mutates the active scoped state', async () => {
  const recall = await dispatchMemory(
    request({ action: 'search', query: 'first' }),
    makeContext(),
    host(),
  );
  assert.equal(recall.kind, 'search');
  assert.equal(recall.kind === 'search' ? recall.items.length : 0, 1);
  assert.equal(recall.kind === 'search' ? recall.items[0]?.id : '', row.id);

  const inspect = await dispatchMemory(
    request({ action: 'inspect', memoryId: row.id }),
    makeContext(),
    host(),
  );
  assert.equal(inspect.kind, 'inspect');
  assert.equal(inspect.kind === 'inspect' ? inspect.item.content : '', row.content);

  const forget = await dispatchMemory(
    request({ action: 'forget', memoryId: row.id }),
    makeContext(),
    host(),
  );
  assert.equal(forget.kind === 'mutation' ? forget.mutation.status : '', 'deleted');

  const invalidate = await dispatchMemory(
    request({ action: 'invalidate', memoryId: row.id, replacementId: 'other' }),
    makeContext(),
    host(),
  );
  assert.equal(invalidate.kind === 'mutation' ? invalidate.mutation.status : '', 'invalidated');
});

test('memory bridge refuses stale sessions, busy sessions, foreign ids and unsupported backends', async () => {
  await assert.rejects(
    dispatchMemory(
      request({ action: 'status' }),
      makeContext({ sessionManager: { getSessionId: () => 'other' } }),
      host(),
    ),
    /stale session/,
  );
  await assert.rejects(
    dispatchMemory(request({ action: 'status' }), makeContext({ isIdle: () => false }), host()),
    /idle session/,
  );
  await assert.rejects(
    dispatchMemory(
      request({ action: 'inspect', memoryId: 'ffffffffffffffff' }),
      makeContext(),
      host(),
    ),
    /scoped banks/,
  );
  await assert.rejects(
    dispatchMemory(
      request({ action: 'forget', memoryId: row.id }),
      makeContext({
        memory: {
          status: async () => ({
            backend: 'local',
            active: true,
            writable: true,
            searchable: false,
          }),
          search: async () => ({ items: [] }),
        },
      }),
      host(),
    ),
    /mnemopi/,
  );
  await assert.rejects(
    dispatchMemory(
      request({ action: 'forget', memoryId: row.id }),
      makeContext(),
      host({ liveSession: async () => undefined }),
    ),
    /pinned OMP memory adapter/,
  );
});

test('local memory lists bounded contained artifacts only', async (t: TestContext) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'mem03-local-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(path.join(directory, 'skills', 'demo'), { recursive: true });
  await writeFile(path.join(directory, 'MEMORY.md'), '# Memory\n');
  await writeFile(path.join(directory, 'learned.md'), '# Lessons\n');
  await writeFile(path.join(directory, 'skills', 'demo', 'SKILL.md'), '# Skill\n');
  await writeFile(path.join(directory, 'ignored.txt'), 'ignored');
  const outside = path.join(directory, '..', `outside-${randomUUID()}.md`);
  await writeFile(outside, 'outside');
  t.after(() => rm(outside, { force: true }));
  await symlink(outside, path.join(directory, 'memory_summary.md'));

  const files = await listLocalFiles(directory);
  assert.deepEqual(
    files.map((file) => file.name),
    ['MEMORY.md', 'learned.md', 'skills/demo/SKILL.md'],
  );

  const result = await dispatchMemory(
    request({ action: 'local' }),
    makeContext({
      cwd: '/project',
      memory: {
        status: async () => ({ backend: 'local', active: true, writable: true, searchable: false }),
        search: async () => ({ items: [] }),
      },
    }),
    host({ agentDir: () => '/agent', listFiles: () => listLocalFiles(directory) }),
  );
  assert.equal(result.kind, 'local');
  assert.equal(result.kind === 'local' ? result.files.length : 0, 3);
});

test('native memory command exchanges a private request and response', async (t: TestContext) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'mem03-command-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const previous = process.env.VS_OMP_MEMORY_DIR;
  process.env.VS_OMP_MEMORY_DIR = directory;
  t.after(() => {
    if (previous === undefined) delete process.env.VS_OMP_MEMORY_DIR;
    else process.env.VS_OMP_MEMORY_DIR = previous;
  });
  let handler: ((args: string, native: MemoryContext) => Promise<void>) | undefined;
  const api: MemoryBridgeApi = {
    registerCommand: (_name, command) => {
      handler = command.handler;
    },
    pi: {
      AgentRegistry: {
        global: () => ({
          list: () => [
            {
              session: {
                getMnemopiSessionState: () => ({
                  getScopedMemory: () => undefined,
                  editScopedMemory: () => ({ status: 'not_found' }),
                }),
              },
            },
          ],
        }),
      },
    },
  };
  installMemoryBridge(api);
  assert.ok(handler);

  const id = randomUUID();
  const body = request({ action: 'status' });
  body.id = id;
  await writeFile(path.join(directory, `memory-request-${id}.json`), JSON.stringify(body));
  await handler!(id, makeContext());
  const response = memoryResponseSchema.parse(
    JSON.parse(await readFile(path.join(directory, `memory-response-${id}.json`), 'utf8')),
  );
  assert.equal(response.ok, true);
  assert.equal(response.ok ? response.kind : '', 'status');
});
