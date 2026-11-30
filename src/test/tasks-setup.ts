import type { TestContext } from 'node:test';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { register } from 'node:module';
import { TerminalManager } from '../terminal.js';
import type { TerminalOptions, TerminalCommand } from '../terminal.js';
import { taskRequest } from '../task-policy.js';
import { fixture, reset, Uri, Task, ProcessExecution } from './vscode-fixture.js';

register(new URL('./vscode-loader.js', import.meta.url), import.meta.url);
const { executeWorkspaceTask } = await import('../host-tasks.js');

export async function setup(context: TestContext, approve?: TerminalOptions['approve']) {
  reset();
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'omp-tasks-'));
  const privateRoot = path.join(cwd, 'private');
  await mkdir(privateRoot);
  fixture.roots = [{ name: 'workspace', uri: Uri.file(cwd), index: 0 }];
  const abort = new AbortController();
  const current = { active: true };
  const scope = {
    sessionId: 'owner',
    cwd,
    privateRoot,
    signal: abort.signal,
    valid: () => current.active,
  };
  const approvals: TerminalCommand[] = [];
  const manager = new TerminalManager({
    ...scope,
    approve: async (command, signal) => {
      approvals.push(structuredClone(command));
      return approve ? approve(command, signal) : true;
    },
  });
  const task = (execution: unknown, name = 'check') =>
    new Task({ type: 'fixture' }, fixture.roots[0], name, 'fixture', execution);
  const processTask = (source = 'process.stdout.write("task passed");') =>
    task(
      new ProcessExecution(process.execPath, ['-e', source], {
        env: { ELECTRON_RUN_AS_NODE: '1' },
      }),
    );
  const invoke = async (input: unknown = { name: 'check', source: 'fixture' }) =>
    JSON.parse(await executeWorkspaceTask(taskRequest.parse(input), scope, manager));
  context.after(async () => {
    await manager.dispose();
    await rm(cwd, { recursive: true, force: true });
  });
  return { cwd, privateRoot, abort, scope, current, approvals, manager, task, processTask, invoke };
}
