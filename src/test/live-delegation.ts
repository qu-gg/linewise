import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { PendingApproval } from '../approvals.js';

type Api = Awaited<ReturnType<typeof import('../extension.js').activate>>;
type Prompt = (
  text: string,
  approve: (approval: PendingApproval) => boolean,
  refused?: boolean,
) => Promise<string>;

const childFile = 'live-child.txt';

function taskInput(task: string) {
  return JSON.stringify({ task, solutionSpace: 'live delegation acceptance' });
}

export async function delegationWorkflow(api: Api, root: string, prompt: Prompt): Promise<void> {
  const file = path.join(root, childFile);
  const reply = await prompt(
    `Use the task tool exactly once with input ${taskInput(
      `Read ${childFile} and report the exact CHILD_VALUE. Do not use any other tool.`,
    )}. Pass that exact object as the single-task input; do not use a batch, context, or tasks array. Then report the child result exactly. Do not use any other tool yourself.`,
    () => false,
  );
  assert.match(reply, /CHILD_VALUE=alpha/, reply);
  const turn = api.status()!.turns.at(-1)!;
  const task = turn.blocks.find(
    (block) =>
      block.kind === 'tool' &&
      (block.toolName === 'task' || block.title?.includes('task')) &&
      /Delegated child usage/.test(block.text),
  );
  assert.ok(task, 'The parent task result must include runtime-reported child usage.');

  await prompt(
    `Use the task tool exactly once with input ${taskInput(
      `Read ${childFile} with read, then use edit to replace CHILD_VALUE=alpha with CHILD_VALUE=beta. Report the exact result. Do not use write or bash.`,
    )}. Pass that exact object as the single-task input; do not use a batch, context, or tasks array. Leave the edit in review. Do not use any other tool yourself.`,
    () => false,
  );
  const changes = api.status()!.changes.filter((change) => change.name === childFile);
  assert.equal(changes.length, 1, JSON.stringify(api.status()!.changes));
  assert.equal(changes[0]!.kind, 'edit');
  assert.equal(await readFile(file, 'utf8'), 'CHILD_VALUE=beta\n');
  await api.request!({ v: 1, type: 'discard', id: changes[0]!.id });
  assert.equal(await readFile(file, 'utf8'), 'CHILD_VALUE=alpha\n');
  assert.equal(api.status()!.changes.length, 0);
  console.log('PASS: real-model child read, reported usage and parent-reviewed edit Discard.');
}
