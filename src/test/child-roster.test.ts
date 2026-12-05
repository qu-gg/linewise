import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ChildEntry } from '../child-registry.js';
import { HostTools, setup } from './host-tools-setup.js';

test('parent finish publishes a running child roster as stopped', async (context) => {
  const { scope, cwd } = await setup(context);
  const directory = path.join(cwd, 'private', 'mutations');
  const snapshots: ChildEntry[][] = [];
  const tools = new HostTools(
    { normalize: async (_target, content) => content },
    { read: async () => '', write: async () => {} },
    directory,
    undefined,
    undefined,
    undefined,
    (_turnId, children) => snapshots.push(children),
  );
  await tools.run(scope, async () => {
    await writeFile(
      path.join(directory, 'children.jsonl'),
      `${JSON.stringify({
        version: 1,
        at: Date.now(),
        kind: 'start',
        childId: 'child-running',
        taskId: 'TaskRunning',
        agent: 'sub',
        name: 'scout',
        status: 'running',
      })}\n`,
      { mode: 0o600 },
    );
  });
  assert.equal(snapshots.at(-1)?.[0]?.status, 'stopped');
  assert.equal(snapshots.at(-1)?.[0]?.taskId, 'TaskRunning');
});
