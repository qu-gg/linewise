import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { exchangeMemory, writeMemoryResponse } from '../memory-client.js';
import { memoryResponseSchema } from '../memory-protocol.js';

const sessionId = 'session-1';
const status = { backend: 'mnemopi', active: true, writable: true, searchable: true };

async function directory(t: TestContext): Promise<string> {
  const target = await mkdtemp(path.join(tmpdir(), 'mem03-client-'));
  t.after(() => rm(target, { recursive: true, force: true }));
  return target;
}

test('memory client exchanges a private request and response', async (t: TestContext) => {
  const root = await directory(t);
  const response = await exchangeMemory(
    root,
    async (text) => {
      assert.match(text, /^\/vs-omp-memory /);
      const id = text.split(' ')[1]!;
      const request = JSON.parse(
        await readFile(path.join(root, `memory-request-${id}.json`), 'utf8'),
      ) as { id: string; action: string };
      assert.equal(request.action, 'status');
      await writeFile(
        path.join(root, `memory-response-${id}.json`),
        JSON.stringify({ id, ok: true, kind: 'status', status }),
      );
    },
    sessionId,
    { action: 'status' },
  );
  assert.equal(response.kind, 'status');
});

test('memory client rejects mismatched, failed, malformed and oversized responses', async (t: TestContext) => {
  const root = await directory(t);
  const operate = (body: (id: string) => unknown) =>
    exchangeMemory(
      root,
      async (text) => {
        const id = text.split(' ')[1]!;
        const value = body(id);
        if (value instanceof Uint8Array)
          await writeFile(path.join(root, `memory-response-${id}.json`), value);
        else
          await writeFile(
            path.join(root, `memory-response-${id}.json`),
            typeof value === 'string' ? value : JSON.stringify(value),
          );
      },
      sessionId,
      { action: 'status' },
    );

  await assert.rejects(
    operate(() => ({
      id: '11111111-2222-4333-8444-555555555555',
      ok: true,
      kind: 'status',
      status,
    })),
    /identity mismatch/,
  );
  await assert.rejects(
    operate((id) => ({ id, ok: false, error: 'backend unavailable' })),
    /backend unavailable/,
  );
  await assert.rejects(
    operate(() => '{invalid'),
    SyntaxError,
  );
  await assert.rejects(
    operate(() => new Uint8Array(2 * 1024 * 1024 + 1)),
    /exceeds the supported size/,
  );
});

test('memory responses are written atomically and cleaned up on failure', async (t: TestContext) => {
  const root = await directory(t);
  const id = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  await writeMemoryResponse(root, id, { id, ok: true, kind: 'local', files: [] });
  const parsed = memoryResponseSchema.parse(
    JSON.parse(await readFile(path.join(root, `memory-response-${id}.json`), 'utf8')),
  );
  assert.equal(parsed.ok, true);

  const blocked = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
  await mkdir(path.join(root, `memory-response-${blocked}.json`));
  await assert.rejects(
    writeMemoryResponse(root, blocked, { id: blocked, ok: true, kind: 'local', files: [] }),
  );
});
