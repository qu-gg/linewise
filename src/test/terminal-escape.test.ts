import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { watch } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TerminalManager } from '../terminal.js';
import { eventuallyNotRunning } from './process-liveness.js';

async function fixture(context: TestContext) {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'omp-terminal-escape-'));
  const abort = new AbortController();
  const manager = new TerminalManager({
    sessionId: 'owner',
    cwd,
    signal: abort.signal,
    approve: async () => true,
  });
  context.after(async () => {
    await manager.dispose();
    await rm(cwd, { recursive: true, force: true });
  });
  return { cwd, manager };
}

function marker(cwd: string): Promise<{ parent: number; child: number }> {
  return new Promise((resolve, reject) => {
    const watcher = watch(cwd, (_event, fileName) => {
      if (fileName !== 'ready.json') return;
      watcher.close();
      clearTimeout(timer);
      void readFile(path.join(cwd, 'ready.json'), 'utf8').then(JSON.parse).then(resolve, reject);
    });
    const timer = setTimeout(() => {
      watcher.close();
      reject(new Error('Terminal fixture did not signal readiness.'));
    }, 3000);
    watcher.once('error', (error) => {
      watcher.close();
      clearTimeout(timer);
      reject(error);
    });
  });
}

test(
  'an escaped descendant holding stdio cannot delay terminal completion',
  { timeout: 5000 },
  async (context) => {
    const { manager, cwd } = await fixture(context);
    const ready = marker(cwd);
    const source =
      'const fs=require("node:fs");const child=require("node:child_process").spawn(process.execPath,["-e","setInterval(()=>{},1000);"],{detached:true,stdio:["ignore","inherit","inherit"]});child.unref();child.once("spawn",()=>{fs.writeFileSync("ready.tmp",JSON.stringify({parent:process.pid,child:child.pid}));fs.renameSync("ready.tmp","ready.json");process.exit(0);});';
    const handle = await manager.create({
      sessionId: 'owner',
      command: process.execPath,
      args: ['-e', source],
      env: [{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }],
    });
    const request = { sessionId: 'owner', ...handle };
    const pids = await ready;
    const started = Date.now();
    assert.equal((await manager.waitForExit(request)).exitCode, 0);
    assert.ok(
      Date.now() - started < 1500,
      'terminal completion must stay within the settle window',
    );
    await manager.release(request);
    process.kill(pids.child, 'SIGKILL');
    await eventuallyNotRunning(pids.child);
  },
);
