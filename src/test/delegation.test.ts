import assert from 'node:assert/strict';
import test from 'node:test';
import { readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { taskRequest } from '../task-policy.js';
import { delegationRequest, delegationRequestReason } from '../delegation-policy.js';
import { installNativeTask } from '../native-task.js';
import type { NativeEditApi } from '../native-edit.js';
import { fixture } from './vscode-fixture.js';
import { setup } from './tasks-setup.js';

const { guardReason } = await import('../omp-guard.js');

test('delegation shapes are native task only; workspace_task stays fail closed', async (context) => {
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
    assert.equal(guardReason({ toolName: 'task', input }), undefined);
    assert.match(
      guardReason({ toolName: 'workspace_task', input })!,
      /Invalid named workspace task/,
    );
    const id = randomUUID();
    await assert.rejects(
      handlers.get('tool_call')!({ toolName: 'workspace_task', toolCallId: id, input }),
    );
    await assert.rejects(tool.execute(id, input, current.scope.signal, undefined, native));
  }
  await assert.rejects(readdir(path.join(current.privateRoot, 'mutations')), {
    code: 'ENOENT',
  });
  assert.equal(current.approvals.length, 0);
  assert.equal(fixture.taskRuns.length, 0);
});

test('delegated task policy accepts only bounded read-only child work', () => {
  assert.equal(
    delegationRequest.safeParse({ agent: 'scout', task: 'inspect', solutionSpace: 'open' }).success,
    true,
  );
  assert.equal(
    delegationRequest.safeParse({ task: 'inspect', solutionSpace: 'open' }).success,
    true,
  );
  assert.equal(
    delegationRequest.safeParse({ task: 'inspect', solutionSpace: 'open', context: '' }).success,
    true,
  );
  assert.equal(
    delegationRequest.safeParse({
      context: 'shared background',
      tasks: [{ agent: 'scout', task: 'inspect', solutionSpace: 'open' }],
    }).success,
    true,
  );
  assert.equal(
    delegationRequest.safeParse({
      context: 'bounded batch',
      tasks: Array.from({ length: 8 }, () => ({ task: 'inspect', solutionSpace: 'open' })),
    }).success,
    true,
  );
  for (const input of [
    {},
    { task: 'inspect', steps: ['inspect'], solutionSpace: 'open' },
    { task: 'inspect', solutionSpace: 'open', tools: ['write'] },
    { task: 'inspect', solutionSpace: 'open', command: 'injected' },
    { task: 'inspect', solutionSpace: 'open', context: 'shared' },
    { context: 'shared', tasks: [] },
    { context: 'shared', tasks: [{ task: 'inspect', solutionSpace: 'open' }], extra: true },
    {
      context: 'over limit',
      tasks: Array.from({ length: 9 }, () => ({ task: 'inspect', solutionSpace: 'open' })),
    },
  ])
    assert.equal(delegationRequest.safeParse(input).success, false, JSON.stringify(input));
});

test('delegated task validation names the failing path and reason', () => {
  assert.equal(delegationRequestReason('not an object'), 'input expected object, received string');
  assert.equal(delegationRequestReason([]), 'input expected object, received array');
  assert.match(
    delegationRequestReason({ tasks: [{ agent: 'scout', task: 'inspect' }] })!,
    /^context /,
  );
  assert.match(delegationRequestReason({ task: 'inspect' })!, /^solutionSpace /);
  assert.match(
    delegationRequestReason({ task: 'inspect', solutionSpace: 'open', bogus: true })!,
    /Unrecognized key: "bogus"/,
  );
  assert.match(
    delegationRequestReason({ context: 'shared', tasks: [{ task: 'inspect' }] })!,
    /^tasks\.0\.solutionSpace /,
  );
  assert.equal(
    delegationRequestReason({ agent: 'scout', task: 'inspect', solutionSpace: 'open' }),
    undefined,
  );
});
