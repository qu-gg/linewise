import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { MutationBroker } from '../mutations.js';
import type { GuardEvent } from '../omp-guard.js';

register(new URL('./vscode-loader.js', import.meta.url), import.meta.url);
// omp-guard imports vscode, so it must load after the test loader is registered.
const { default: installGuard, guardReason } = await import('../omp-guard.js');

async function directoryReads(directory: string, read: (target: string) => Promise<unknown>) {
  await mkdir(path.join(directory, 'folder.txt'));
  await writeFile(path.join(directory, 'folder.txt', 'nested.bin'), 'arbitrary text extension');
  await writeFile(path.join(directory, 'binary.bin'), 'not an admitted mutation type');
  await mkdir(path.join(directory, '.omp/agent/sessions'), { recursive: true });
  await writeFile(path.join(directory, '.omp/agent/sessions/local.md'), 'workspace-owned history');
  for (const target of [
    '.',
    directory,
    `${directory}/`,
    'folder.txt',
    'binary.bin',
    'folder.txt/nested.bin:1-2',
    '.omp/agent/sessions/local.md',
  ])
    assert.equal(await read(target), undefined);
  await symlink(path.dirname(directory), path.join(directory, 'outside'));
  for (const target of ['private', 'alias.txt', 'outside', path.dirname(directory)])
    assert.ok(await read(target));
}

test('bash guard names rejected fields and accepts bounded start waits', () => {
  const reason = (input: Record<string, unknown>) => guardReason({ toolName: 'bash', input });
  assert.equal(reason({ command: 'pwd' }), undefined);
  assert.equal(reason({ command: 'pwd', action: 'start', waitMs: 10000 }), undefined);
  assert.match(
    reason({ command: 'pwd', action: 'start', jobId: randomUUID(), waitMs: 10000 }) ?? '',
    /jobId/,
  );
  assert.match(reason({ command: 'pwd', action: 'run', waitMs: 10000 }) ?? '', /waitMs/);
  assert.match(reason({ action: 'start', waitMs: 10000 }) ?? '', /non-empty "command"/);
  assert.match(reason({ command: 'pwd', service: true }) ?? '', /Unknown bash field/);
  assert.match(reason({ command: 'pwd', timeout: 121 }) ?? '', /0-120 seconds/);
  assert.match(reason({ action: 'wait', jobId: randomUUID(), waitMs: 1 }) ?? '', /waitMs/);
  assert.match(reason({ action: 'output' }) ?? '', /requires the owned "jobId"/);
});

type ToolGuard = (
  event: GuardEvent,
  context: { cwd: string; agent?: { kind: 'main' | 'sub' } },
) => Promise<{ block?: true; reason?: string; input?: Record<string, unknown> } | undefined>;

type ChildStart = (
  event?: unknown,
  context?: {
    cwd: string;
    agent?: { kind: 'main' | 'sub' };
    sessionManager?: { getSessionId(): string; getSessionFile?(): string | undefined };
  },
) => Promise<void>;
type ChildBefore = (
  event: { systemPrompt: string },
  context?: { cwd: string; agent?: { kind: 'main' | 'sub' } },
) => { systemPrompt: string };
type ToolResult = (
  event: {
    toolName: string;
    content: { type: string; text?: string }[];
    details?: unknown;
  },
  context?: { agent?: { kind: 'main' | 'sub' } },
) => { content: { type: string; text?: string }[] } | undefined;

type Lifecycle = (
  event: unknown,
  context?: {
    cwd: string;
    agent?: { kind: 'main' | 'sub' };
    sessionManager?: { getSessionId(): string; getSessionFile?(): string | undefined };
  },
) => void;

async function guardFilesystemChecks(
  directory: string,
  artifacts: string,
  invoke: (toolName: string, target: string) => ReturnType<ToolGuard>,
) {
  await writeFile(path.join(artifacts, 'history.txt'), 'private');
  await symlink(path.join(artifacts, 'history.txt'), path.join(directory, 'alias.txt'));
  for (const target of ['private/history.txt', 'alias.txt', '.omp/agent/sessions/internal.txt'])
    assert.equal((await invoke('write', target))?.block, true);
  await writeFile(path.join(directory, 'normal.txt'), 'text');
  assert.equal(await invoke('read', 'normal.txt'), undefined);
  await directoryReads(directory, (target) => invoke('read', target));
  for (const target of [
    'memory://root',
    'memory://root/MEMORY.md',
    'memory://root/learned.md:1-5',
    'memory://01297676fea28594',
  ])
    assert.equal(await invoke('read', target), undefined, target);
  for (const target of [
    'memory://',
    'memory://user@root',
    'memory://root/../MEMORY.md',
    'memory://root?mode=raw',
  ])
    assert.ok((await invoke('read', target))?.block, target);
  await writeFile(path.join(directory, 'large.txt'), 'x'.repeat(1024 * 1024 + 1));
  assert.equal(await invoke('read', 'large.txt'), undefined);
  assert.equal((await invoke('bash', 'normal.txt'))?.block, true);
  assert.equal(await invoke('todo', ''), undefined);
}

function guardResultChecks(result: ToolResult) {
  const body = { type: 'text', text: 'body' };
  const summary = result(
    { toolName: 'task', content: [body], details: { results: [{ id: 'Alpha' }] } },
    { agent: { kind: 'main' } },
  );
  assert.ok(summary);
  assert.equal(summary.content.length, 2);
  assert.match(summary.content[1]?.text ?? '', /Alpha/);
  assert.equal(
    result(
      { toolName: 'task', content: [body], details: { results: [{ id: 'Alpha' }] } },
      { agent: { kind: 'sub' } },
    ),
    undefined,
  );
  assert.equal(
    result({ toolName: 'read', content: [body] }, { agent: { kind: 'main' } }),
    undefined,
  );
  assert.equal(
    result({ toolName: 'task', content: [body], details: {} }, { agent: { kind: 'main' } }),
    undefined,
  );
}

async function delegatedGuardChecks(options: {
  start: ChildStart;
  guard: ToolGuard;
  before: ChildBefore;
  directory: string;
  activeTools: () => string[];
  artifacts: string;
}) {
  const { start, guard, before, directory, activeTools, artifacts } = options;
  process.env.VS_OMP_ARTIFACTS_ROOT = artifacts;
  const child = (toolName: string, target: string) =>
    guard(
      { toolName, input: { path: target, content: 'text', command: 'true' } },
      { cwd: directory, agent: { kind: 'sub' } },
    );
  await start({}, { cwd: directory, agent: { kind: 'sub' } });
  assert.deepEqual(activeTools(), ['read', 'write', 'grep', 'glob', 'edit']);
  const childPrompt = before(
    { systemPrompt: 'child' },
    { cwd: directory, agent: { kind: 'sub' } },
  ).systemPrompt;
  assert.match(childPrompt, /read, write, grep, and glob.*parent-reviewed edit/);
  assert.doesNotMatch(childPrompt, /VS Code OMP host capabilities/);
  assert.equal(await child('read', 'normal.txt'), undefined);
  assert.equal((await child('read', '../outside'))?.block, true);
  assert.equal(await child('grep', 'normal.txt'), undefined);
  assert.equal((await child('grep', '../outside'))?.block, true);
  assert.equal(await child('glob', '*.txt'), undefined);
  assert.equal((await child('glob', '../*'))?.block, true);
  assert.equal(await child('write', 'normal.txt'), undefined);
  assert.equal((await child('write', '../outside'))?.block, true);
  assert.equal(
    await guard(
      { toolName: 'edit', input: { input: '[normal.txt#ABCD]\n1.=1:\n+text' } },
      { cwd: directory, agent: { kind: 'sub' } },
    ),
    undefined,
  );
  const childEdit = (target: string) =>
    guard(
      { toolName: 'edit', input: { path: target, input: '[normal.txt#ABCD]\n1.=1:\n+text' } },
      { cwd: directory, agent: { kind: 'sub' } },
    );
  assert.equal(await childEdit('normal.txt'), undefined);
  for (const target of ['../outside', 'outside', `${artifacts}/history.txt`])
    assert.equal((await childEdit(target))?.block, true, target);
  for (const toolName of [
    'bash',
    'fetch',
    'browser',
    'task',
    'workspace_task',
    'todo',
    'rename',
    'code_action',
    'notebook_edit',
    'ask',
  ])
    assert.equal((await child(toolName, 'normal.txt'))?.block, true, toolName);
  const delegated = (input: Record<string, unknown>) =>
    guard({ toolName: 'task', input }, { cwd: directory });
  assert.deepEqual(await delegated({ task: 'task', solutionSpace: 'space' }), {
    input: { task: 'task', solutionSpace: 'space', agent: 'linewise-delegate' },
  });
  assert.deepEqual(
    await delegated({ context: 'ctx', tasks: [{ task: 'task', solutionSpace: 'space' }] }),
    {
      input: {
        context: 'ctx',
        tasks: [{ task: 'task', solutionSpace: 'space', agent: 'linewise-delegate' }],
      },
    },
  );
}

async function childLifecycleChecks(
  directory: string,
  artifacts: string,
  start: ChildStart,
  messageEnd: Lifecycle,
  lifecycle: (data: unknown) => void,
) {
  const child = {
    cwd: directory,
    agent: { kind: 'sub' as const },
    sessionManager: {
      getSessionId: () => 'child-1',
      getSessionFile: () => '/tmp/sessions/TaskAlpha.jsonl',
    },
  };
  await start({}, child);
  messageEnd({ message: { content: [{ type: 'text', text: 'CHILD_COMPLETE' }] } }, child);
  messageEnd({ message: { content: 'CHILD_STRING' } }, child);
  messageEnd({ message: { content: 42 } }, child);
  messageEnd({}, child);
  messageEnd({ message: { content: 'not a child' } }, { cwd: directory });
  lifecycle({ id: 'TaskAlpha', status: 'completed' });
  lifecycle({ id: 'TaskBeta', status: 'failed' });
  lifecycle({ id: 'TaskGamma', status: 'aborted' });
  lifecycle({ id: 'bad id/with spaces', status: 'completed' });
  lifecycle({ id: 'TaskProto', status: 'constructor' });
  lifecycle({ id: 'TaskIgnored', status: 'started' });
  await childStatusEdgeCases(child, start, lifecycle);
  let recorded: { kind: string; text?: string; taskId?: string; status?: string }[] = [];
  for (let attempt = 0; attempt < 50 && recorded.length < 6; attempt++) {
    try {
      recorded = (await readFile(path.join(artifacts, 'mutations', 'children.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (recorded.length < 6) await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(recorded.some((record) => record.kind === 'text' && record.text === 'CHILD_COMPLETE'));
  assert.ok(recorded.some((record) => record.kind === 'text' && record.text === 'CHILD_STRING'));
  assert.ok(recorded.some((record) => record.kind === 'start' && record.taskId === 'TaskAlpha'));
  assert.ok(
    recorded.some(
      (record) =>
        record.kind === 'done' && record.taskId === 'TaskAlpha' && record.status === 'completed',
    ),
  );
  assert.ok(
    recorded.some(
      (record) =>
        record.kind === 'done' && record.taskId === 'TaskBeta' && record.status === 'failed',
    ),
  );
  assert.ok(
    recorded.some(
      (record) =>
        record.kind === 'done' && record.taskId === 'TaskGamma' && record.status === 'stopped',
    ),
  );
  assert.ok(!recorded.some((record) => record.taskId === 'TaskIgnored'));
  assert.ok(!recorded.some((record) => record.taskId === 'TaskProto'));
  const blocked = path.join(directory, 'blocked');
  await writeFile(blocked, 'x');
  process.env.VS_OMP_ARTIFACTS_ROOT = blocked;
  messageEnd({ message: { content: 'blocked' } }, child);
  lifecycle({ id: 'TaskBlocked', status: 'completed' });
  process.env.VS_OMP_ARTIFACTS_ROOT = artifacts;
  await new Promise((resolve) => setTimeout(resolve, 10));
}

async function childStatusEdgeCases(
  child: NonNullable<Parameters<ChildStart>[1]>,
  start: ChildStart,
  lifecycle: (data: unknown) => void,
) {
  lifecycle(null);
  lifecycle({ status: 'completed' });
  const root = process.env.VS_OMP_ARTIFACTS_ROOT;
  delete process.env.VS_OMP_ARTIFACTS_ROOT;
  lifecycle({ id: 'TaskNoRoot', status: 'completed' });
  if (root === undefined) delete process.env.VS_OMP_ARTIFACTS_ROOT;
  else process.env.VS_OMP_ARTIFACTS_ROOT = root;
  await start({}, { ...child, sessionManager: { getSessionId: () => 'child-2' } });
  await start(
    {},
    {
      ...child,
      sessionManager: {
        getSessionId: () => 'child-3',
        getSessionFile: () => '/tmp/bad name.jsonl',
      },
    },
  );
}

async function scopedShell(directory: string, guard: ToolGuard) {
  const invoke = (target: string) =>
    guard({ toolName: 'read', input: { path: target } }, { cwd: directory });
  const call = {
    toolName: 'bash',
    toolCallId: `call_${randomUUID()}|${'opaque/+'.repeat(70)}`,
    input: { command: 'true' },
  };
  assert.equal((await guard(call, { cwd: directory }))?.block, true);
  let redirect: (() => Promise<void>) | undefined;
  const memory: MemoryBrokerState = { allow: true, requests: [] };
  const broker = new MutationBroker(
    path.join(directory, 'private', 'mutations'),
    async (mutation) => {
      if (mutation.op === 'memory') {
        memory.requests.push(mutation.request);
        if (!memory.allow) throw new Error('Memory write was not approved.');
        return null;
      }
      await redirect?.();
      return null;
    },
    new AbortController().signal,
  );
  await broker.start();
  try {
    assert.equal(await invoke(path.dirname(directory)), undefined);
    redirect = async () => {
      await rm(path.join(directory, 'outside'));
      await symlink(directory, path.join(directory, 'outside'));
    };
    assert.match((await invoke('outside'))!.reason ?? '', /changed after approval/);
    redirect = undefined;
    assert.equal(await guard(call, { cwd: directory }), undefined);
    assert.equal(await broker.permit(call.toolCallId, JSON.stringify(call.input)), true);
    assert.equal(
      (await guard({ ...call, toolCallId: undefined }, { cwd: directory }))?.block,
      true,
    );
    assert.equal(
      await guard(
        { toolName: 'edit', input: { input: '[normal.txt#ABCD]\nREM' } },
        { cwd: directory },
      ),
      undefined,
    );
    await memoryWrites(directory, guard, memory);
  } finally {
    await broker.close();
  }
  delete process.env.VS_OMP_ARTIFACTS_ROOT;
  assert.equal((await guard(call, { cwd: directory }))?.block, true);
}

type MemoryBrokerState = { allow: boolean; requests: unknown[] };

async function memoryWrites(directory: string, guard: ToolGuard, memory: MemoryBrokerState) {
  const retain = {
    toolName: 'retain',
    toolCallId: 'memory-call-1',
    input: { items: [{ content: 'remember this' }, { content: 'and this' }] },
  };
  assert.equal(await guard(retain, { cwd: directory }), undefined);
  assert.deepEqual(memory.requests, [
    { tool: 'retain', items: [{ content: 'remember this' }, { content: 'and this' }] },
  ]);
  memory.allow = false;
  const denied = await guard({ ...retain, toolCallId: 'memory-call-2' }, { cwd: directory });
  assert.equal(denied?.block, true);
  assert.match(denied!.reason ?? '', /not approved/);
  assert.equal(
    (
      await guard(
        {
          toolName: 'memory_edit',
          toolCallId: 'memory-call-3',
          input: { op: 'forget', id: 'abc' },
        },
        { cwd: directory },
      )
    )?.block,
    true,
  );
  memory.allow = true;
  assert.equal(
    await guard(
      {
        toolName: 'memory_edit',
        toolCallId: 'memory-call-4',
        input: { op: 'forget', id: 'abc' },
      },
      { cwd: directory },
    ),
    undefined,
  );
  assert.equal(
    (
      await guard(
        {
          toolName: 'memory_edit',
          toolCallId: 'memory-call-5',
          input: { op: 'update', id: 'abc' },
        },
        { cwd: directory },
      )
    )?.block,
    true,
  );
}

test('installed guard pins tools and refuses private artifacts, symlink aliases and invalid reads', async (context) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'omp-guard-'));
  const original = process.env.VS_OMP_ARTIFACTS_ROOT;
  context.after(async () => {
    if (original === undefined) delete process.env.VS_OMP_ARTIFACTS_ROOT;
    else process.env.VS_OMP_ARTIFACTS_ROOT = original;
    await rm(directory, { recursive: true, force: true });
  });
  const artifacts = path.join(directory, 'private');
  await mkdir(artifacts);
  process.env.VS_OMP_ARTIFACTS_ROOT = artifacts;
  let start!: ChildStart;
  let guard!: ToolGuard;
  let tools: string[] = [];
  let before!: ChildBefore;
  let result!: ToolResult;
  let messageEnd!: Lifecycle;
  let lifecycle!: (data: unknown) => void;
  await installGuard(
    {
      registerTool: () => {},
      registerCommand: () => {},
      appendEntry: () => {},
      on: (event, handler) => {
        if (event === 'session_start') start = handler as typeof start;
        else if (event === 'before_agent_start') before = handler as unknown as typeof before;
        else if (event === 'tool_call') guard = handler as typeof guard;
        else if (event === 'tool_result') result = handler as unknown as typeof result;
        else if (String(event) === 'message_end') messageEnd = handler as unknown as Lifecycle;
      },
      events: {
        on: (channel: string, handler: (data: unknown) => void) => {
          if (channel === 'task:subagent:lifecycle') lifecycle = handler;
        },
      },
      setActiveTools: async (names) => {
        tools = names;
      },
    },
    async () => {},
  );
  await start();
  assert.deepEqual(
    tools,
    'read,write,todo,retain,recall,memory_edit,edit,bash,editor,ask,browser,rename,workspace_task,task,fetch,code_action,notebook_edit'.split(
      ',',
    ),
  );
  const invoke = (toolName: string, target: string) =>
    guard({ toolName, input: { path: target, content: 'text' } }, { cwd: directory });
  await guardFilesystemChecks(directory, artifacts, invoke);
  await scopedShell(directory, guard);
  assert.equal((await invoke('write', 'normal.txt'))?.block, true);
  await delegatedGuardChecks({
    start,
    guard,
    before,
    directory,
    activeTools: () => tools,
    artifacts,
  });
  await childLifecycleChecks(directory, artifacts, start, messageEnd, lifecycle);
  guardResultChecks(result);
});
