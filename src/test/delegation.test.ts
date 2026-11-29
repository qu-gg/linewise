import assert from 'node:assert/strict';
import test from 'node:test';
import { readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { taskRequest } from '../task-policy.js';
import { installNativeTask } from '../native-task.js';
import type { NativeEditApi } from '../native-edit.js';
import { fixture } from './vscode-fixture.js';
import { setup } from './tasks-setup.js';

const { guardReason } = await import('../omp-guard.js');

test('delegation-shaped task calls fail closed before a permit, job, or approval', async (context) => {
  const current = await setup(context);
  const previous = process.env.VS_OMP_ARTIFACTS_ROOT;
  process.env.VS_OMP_ARTIFACTS_ROOT = current.privateRoot;
  context.after(() => {
    if (previous === undefined) delete process.env.VS_OMP_ARTIFACTS_ROOT;
    else process.env.VS_OMP_ARTIFACTS_ROOT = previous;
  });
  let tool!: Parameters<NativeEditApi['registerTool']>[0];
  const handlers = new Map<string, (event: any) => Promise<void>>();
  installNativeTask({
    on: (name, handler) => {
      handlers.set(name, handler as (event: any) => Promise<void>);
    },
    registerTool: (definition) => {
      tool = definition;
    },
  } as NativeEditApi);
  const native = { cwd: current.cwd, sessionManager: { getSessionId: () => 'owner' } };
  for (const input of [
    {
      context: 'shared background',
      tasks: [{ agent: 'scout', task: 'inspect', solutionSpace: 'open' }],
    },
    { agent: 'scout', task: 'inspect', solutionSpace: 'open' },
  ]) {
    assert.equal(taskRequest.safeParse(input).success, false);
    assert.match(guardReason({ toolName: 'task', input })!, /Invalid named workspace task/);
    const id = randomUUID();
    await assert.rejects(handlers.get('tool_call')!({ toolName: 'task', toolCallId: id, input }));
    await assert.rejects(tool.execute(id, input, current.scope.signal, undefined, native));
  }
  await assert.rejects(readdir(path.join(current.privateRoot, 'mutations')), {
    code: 'ENOENT',
  });
  assert.equal(current.approvals.length, 0);
  assert.equal(fixture.taskRuns.length, 0);
});
