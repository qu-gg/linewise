import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';
import { fixture, reset, Uri } from './vscode-fixture.js';

register(new URL('./vscode-loader.js', import.meta.url), import.meta.url);
const { HostTools } = await import('../host-tools.js');
const { exchangeResult } = await import('../mutations.js');

test('native request mutations publish input once and skip subagent calls', async (context) => {
  reset();
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'omp-tool-input-'));
  fixture.roots = [{ name: 'workspace', uri: Uri.file(cwd), index: 0 }];
  context.after(() => rm(cwd, { recursive: true, force: true }));
  const directory = path.join(cwd, 'mutations');
  const published: { turnId: string; toolCallId: string; input: unknown }[] = [];
  const tools = new HostTools(
    { normalize: async (_target, content) => content },
    { read: async () => '', write: async () => {} },
    directory,
    async () => true,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    (turnId, toolCallId, input) => published.push({ turnId, toolCallId, input }),
  );
  const abort = new AbortController();
  context.after(() => tools.finish());
  await tools.run(
    {
      sessionId: 'native',
      owner: 'local',
      turnId: 'turn',
      cwd,
      signal: abort.signal,
      valid: () => true,
    },
    async () => {
      const request = [{ op: 'browser' as const, request: { action: 'pages' as const } }];
      await exchangeResult(directory, request, abort.signal, 'call-main');
      await exchangeResult(directory, request, abort.signal, 'call-main');
      await exchangeResult(directory, request, abort.signal, 'call-child', {
        sessionId: 'child',
        agent: 'sub',
      });
    },
  );
  assert.deepEqual(published, [
    { turnId: 'turn', toolCallId: 'call-main', input: { action: 'pages' } },
  ]);
});
