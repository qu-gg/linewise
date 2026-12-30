import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MutationBroker } from '../mutations.js';
import type { GuardEvent } from '../omp-guard.js';

register(new URL('./vscode-loader.js', import.meta.url), import.meta.url);
const { default: installGuard } = await import('../omp-guard.js');

type GuardContext = {
  cwd: string;
  getApprovalMode?: () => string;
  agent?: { kind: 'main' | 'sub' };
};
type GuardResult = { block?: true; reason?: string; input?: Record<string, unknown> } | undefined;
type GuardHandler = (event: GuardEvent, context: GuardContext) => Promise<GuardResult>;

async function prepareWorkspace(context: {
  after(fn: () => Promise<void>): void;
}): Promise<{ directory: string; artifacts: string }> {
  const directory = await mkdtemp(path.join(tmpdir(), 'omp-approval-'));
  const artifacts = path.join(directory, 'private');
  const original = process.env.VS_OMP_ARTIFACTS_ROOT;
  context.after(async () => {
    if (original === undefined) delete process.env.VS_OMP_ARTIFACTS_ROOT;
    else process.env.VS_OMP_ARTIFACTS_ROOT = original;
    await rm(directory, { recursive: true, force: true });
  });
  await mkdir(artifacts);
  await writeFile(path.join(directory, 'normal.txt'), 'text');
  await mkdir(path.join(directory, 'folder.txt'));
  process.env.VS_OMP_ARTIFACTS_ROOT = artifacts;
  return { directory, artifacts };
}

async function installFixture(): Promise<{
  guard: GuardHandler;
  finalGuard: GuardHandler;
}> {
  let start!: () => Promise<void>;
  let guard!: GuardHandler;
  let finalGuard!: GuardHandler;
  await installGuard(
    {
      registerTool: () => {},
      registerCommand: () => {},
      appendEntry: () => {},
      on: (event, handler) => {
        if (event === 'session_start') start = handler as unknown as () => Promise<void>;
        else if (event === 'tool_call') guard = handler as unknown as GuardHandler;
        else if (event === 'tool_call_final') finalGuard = handler as unknown as GuardHandler;
      },
      events: { on: () => {} },
      setActiveTools: async () => {},
    },
    async () => {},
  );
  await start();
  return { guard, finalGuard };
}

async function blockReason(result: Promise<GuardResult>): Promise<string> {
  const settled = await result;
  assert.equal(settled?.block, true);
  return settled?.reason ?? '';
}

function writeMode(directory: string) {
  return { cwd: directory, getApprovalMode: () => 'write' };
}

test('final guard checks parent approval mode', async (context) => {
  const { directory } = await prepareWorkspace(context);
  const { finalGuard } = await installFixture();
  assert.match(
    await blockReason(finalGuard({ toolName: 'todo', input: {} }, { cwd: directory })),
    /approval mode is unavailable/,
  );
  assert.match(
    await blockReason(
      finalGuard(
        { toolName: 'todo', input: {} },
        { cwd: directory, getApprovalMode: () => 'bogus' },
      ),
    ),
    /unsupported approval mode/,
  );
  assert.match(
    await blockReason(
      finalGuard(
        { toolName: 'todo', input: {} },
        { cwd: directory, getApprovalMode: () => 'yolo' },
      ),
    ),
    /YOLO approval mode/,
  );
  assert.equal(
    await finalGuard(
      { toolName: 'todo', input: {} },
      { cwd: directory, getApprovalMode: () => 'always-ask' },
    ),
    undefined,
  );
});

test('final guard revalidates final paths', async (context) => {
  const { directory } = await prepareWorkspace(context);
  const { guard, finalGuard } = await installFixture();
  const mode = writeMode(directory);
  const read = { toolName: 'read', toolCallId: 'final-read', input: { path: 'normal.txt' } };
  assert.equal(await guard(read, { cwd: directory }), undefined);
  assert.equal(await finalGuard(read, mode), undefined);
  assert.equal(
    await guard({ ...read, toolCallId: 'final-read-change' }, { cwd: directory }),
    undefined,
  );
  assert.match(
    await blockReason(
      finalGuard({ ...read, toolCallId: 'final-read-change', input: { path: 'folder.txt' } }, mode),
    ),
    /changed after/,
  );
  assert.match(
    await blockReason(finalGuard({ toolName: 'read', input: { path: 'missing.txt' } }, mode)),
    /ENOENT|no such file/,
  );
  assert.equal(
    await finalGuard({ toolName: 'write', input: { path: 'normal.txt', content: 'text' } }, mode),
    undefined,
  );
  assert.match(
    await blockReason(
      finalGuard(
        { toolName: 'write', input: { path: 'private/history.txt', content: 'text' } },
        mode,
      ),
    ),
    /internal session artifacts/,
  );
});

test('final guard rejects rewritten edit and task inputs', async (context) => {
  const { directory } = await prepareWorkspace(context);
  const { guard, finalGuard } = await installFixture();
  const mode = writeMode(directory);
  const edit = {
    toolName: 'edit',
    toolCallId: 'final-edit',
    input: { input: '[normal.txt#ABCD]\n1.=1:\n+text' },
  };
  assert.equal(await guard(edit, { cwd: directory }), undefined);
  assert.equal(
    await finalGuard(
      { ...edit, input: { ...edit.input, path: 'normal.txt', paths: ['normal.txt'] } },
      mode,
    ),
    undefined,
  );
  assert.equal(
    await guard({ ...edit, toolCallId: 'final-edit-change' }, { cwd: directory }),
    undefined,
  );
  assert.match(
    await blockReason(
      finalGuard({ ...edit, toolCallId: 'final-edit-change', input: { input: 'changed' } }, mode),
    ),
    /changed after/,
  );
  const task = {
    toolName: 'task',
    toolCallId: 'final-task',
    input: { task: 'task', solutionSpace: 'space' },
  };
  const delegated = await guard(task, { cwd: directory });
  assert.deepEqual(delegated, {
    input: { task: 'task', solutionSpace: 'space', agent: 'linewise-delegate' },
  });
  assert.equal(await finalGuard({ ...task, input: delegated!.input! }, mode), undefined);
  assert.deepEqual(await guard({ ...task, toolCallId: 'final-task-change' }, { cwd: directory }), {
    input: { task: 'task', solutionSpace: 'space', agent: 'linewise-delegate' },
  });
  assert.match(
    await blockReason(
      finalGuard(
        {
          ...task,
          toolCallId: 'final-task-change',
          input: { ...delegated!.input!, task: 'changed' },
        },
        mode,
      ),
    ),
    /changed after/,
  );
  const child = { cwd: directory, agent: { kind: 'sub' as const }, getApprovalMode: () => 'yolo' };
  assert.equal(
    await finalGuard({ toolName: 'read', input: { path: 'normal.txt' } }, child),
    undefined,
  );
  assert.equal(
    (await finalGuard({ toolName: 'read', input: { path: '../outside' } }, child))?.block,
    true,
  );
});

test('final guard tracks shell and memory approvals', async (context) => {
  const { directory, artifacts } = await prepareWorkspace(context);
  const { guard, finalGuard } = await installFixture();
  const mode = writeMode(directory);
  const broker = new MutationBroker(
    path.join(artifacts, 'mutations'),
    async (mutation) => {
      if (mutation.op === 'memory') return null;
      throw new Error('Unexpected mutation');
    },
    new AbortController().signal,
  );
  await broker.start();
  try {
    const call = { toolName: 'bash', toolCallId: 'call_1', input: { command: 'true' } };
    assert.equal(await guard(call, { cwd: directory }), undefined);
    assert.equal(await finalGuard(call, mode), undefined);
    const changed = { ...call, toolCallId: 'call_2' };
    assert.equal(await guard(changed, { cwd: directory }), undefined);
    assert.match(
      await blockReason(finalGuard({ ...changed, input: { command: 'false' } }, mode)),
      /changed after/,
    );
    const retain = {
      toolName: 'retain',
      toolCallId: 'memory_1',
      input: { items: [{ content: 'keep' }] },
    };
    assert.equal(await guard(retain, { cwd: directory }), undefined);
    assert.equal(await finalGuard(retain, mode), undefined);
    const changedRetain = { ...retain, toolCallId: 'memory_2' };
    assert.equal(await guard(changedRetain, { cwd: directory }), undefined);
    assert.match(
      await blockReason(
        finalGuard({ ...changedRetain, input: { items: [{ content: 'changed' }] } }, mode),
      ),
      /changed after/,
    );
    const edit = {
      toolName: 'memory_edit',
      toolCallId: 'memory_3',
      input: { op: 'forget', id: 'abc' },
    };
    assert.equal(await guard(edit, { cwd: directory }), undefined);
    assert.equal(await finalGuard(edit, mode), undefined);
    const changedEdit = { ...edit, toolCallId: 'memory_4' };
    assert.equal(await guard(changedEdit, { cwd: directory }), undefined);
    assert.match(
      await blockReason(
        finalGuard({ ...changedEdit, input: { op: 'forget', id: 'changed' } }, mode),
      ),
      /changed after/,
    );
  } finally {
    await broker.close();
  }
});

test('approval tracker caps remembered tool inputs', async (context) => {
  const { directory } = await prepareWorkspace(context);
  const { guard, finalGuard } = await installFixture();
  for (let index = 0; index < 513; index++)
    assert.equal(
      await guard({ toolName: 'todo', toolCallId: `cap-${index}`, input: {} }, { cwd: directory }),
      undefined,
    );
  assert.equal(
    await finalGuard({ toolName: 'todo', toolCallId: 'cap-0', input: {} }, writeMode(directory)),
    undefined,
  );
});
