import assert from 'node:assert/strict';
import test from 'node:test';
import { RunningTerminal } from '../terminal.js';
import type { TerminalCommand } from '../terminal.js';
import { settleProcessGroup, waitForProcessGroupExit } from '../process-group.js';

function command(source: string): TerminalCommand {
  return {
    command: process.execPath,
    args: ['-e', source],
    cwd: process.cwd(),
    env: { ELECTRON_RUN_AS_NODE: '1' },
    outputByteLimit: 65536,
  };
}

test(
  'managed terminal exit waits for the owned process group to disappear',
  { timeout: 5000 },
  async () => {
    let alive = true;
    const terminal = new RunningTerminal(
      command('setInterval(()=>{},1000);'),
      null,
      undefined,
      () => alive,
    );
    await terminal.ready;
    const done = terminal.done;
    terminal.terminate('test-cleanup');
    while (!terminal.snapshot().exitStatus) await new Promise((resolve) => setImmediate(resolve));
    let settled = false;
    void done.then(() => (settled = true));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(settled, false);
    alive = false;
    assert.equal((await done)._meta?.['vs-omp/termination'], 'test-cleanup');
  },
);

test('process group cleanup fails closed at its deadline', async () => {
  await assert.rejects(
    waitForProcessGroupExit(1, () => true, 20, 5),
    /cleanup deadline/,
  );
  assert.match(String(await settleProcessGroup(1, () => true, 20)), /cleanup deadline/);
  assert.equal(await settleProcessGroup(undefined), undefined);
});
