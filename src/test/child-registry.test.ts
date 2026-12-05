import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ChildRegistry } from '../child-registry.js';

function event(childId: string, kind: string, extra: Record<string, unknown> = {}) {
  return JSON.stringify({
    version: 1,
    at: Date.now(),
    kind,
    childId,
    agent: 'sub',
    name: 'scout',
    ...extra,
  });
}

async function loaded(registry: ChildRegistry, count: number): Promise<void> {
  for (let attempt = 0; attempt < 50 && registry.snapshot().length < count; attempt++)
    await new Promise((resolve) => setTimeout(resolve, 10));
}

test('child registry bounds and attributes guard events to one parent prompt', async (context) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'vs-omp-children-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const updates: unknown[] = [];
  const registry = new ChildRegistry(directory, (children) => updates.push(children));
  context.after(() => registry.stop());
  await registry.start();
  await writeFile(
    path.join(directory, 'children.jsonl'),
    [
      event('child-1', 'start', { status: 'running' }),
      event('child-1', 'tool', { toolName: 'read', text: 'child-input.txt' }),
      event('child-1', 'text', { text: 'CHILD_COMPLETE' }),
      event('child-1', 'done', { status: 'completed' }),
      '{"version":1,"kind":"tool"',
      event('child-2', 'start', { status: 'running' }),
    ].join('\n') + '\n',
    { mode: 0o600 },
  );
  await loaded(registry, 2);
  assert.equal(registry.has('child-1'), true);
  assert.equal(registry.has('child-3'), false);
  const children = registry.snapshot();
  assert.equal(children.length, 2);
  assert.equal(children[0]!.status, 'completed');
  assert.equal(children[0]!.transcript[0]!.kind, 'tool');
  for (let attempt = 0; attempt < 50 && updates.length === 0; attempt++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(updates.length >= 1);
  assert.equal(children[0]!.transcript[1]!.text, 'CHILD_COMPLETE');
  assert.equal(children[1]!.status, 'running');
  assert.ok(updates.length >= 1);
});

test('runtime task ids reconcile roster status and retirement freezes it', async (context) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'vs-omp-children-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const updates: unknown[] = [];
  const registry = new ChildRegistry(directory, (children) => updates.push(children));
  context.after(() => registry.stop());
  await registry.start();
  const file = path.join(directory, 'children.jsonl');
  await writeFile(
    file,
    [
      event('child-running', 'start', { status: 'running', taskId: 'TaskRunning' }),
      event('child-failed', 'start', { status: 'running', taskId: 'TaskFailed' }),
      event('TaskFailed', 'done', { taskId: 'TaskFailed', status: 'failed' }),
    ].join('\n') + '\n',
    { mode: 0o600 },
  );
  await loaded(registry, 2);
  assert.equal(registry.has('child-running'), true);
  const children = registry.snapshot();
  assert.equal(children.length, 2);
  assert.equal(children.find((child) => child.taskId === 'TaskFailed')?.status, 'failed');
  assert.equal(children.find((child) => child.taskId === 'TaskFailed')?.id, 'child-failed');
  const retired = registry.retire();
  assert.equal(retired.find((child) => child.taskId === 'TaskRunning')?.status, 'stopped');
  assert.equal(retired.find((child) => child.taskId === 'TaskFailed')?.status, 'failed');
  const before = updates.length;
  await appendFile(
    file,
    `${event('TaskRunning', 'done', { taskId: 'TaskRunning', status: 'completed' })}\n`,
  );
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(updates.length, before);
});
