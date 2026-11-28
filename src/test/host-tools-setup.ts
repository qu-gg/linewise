import type { TestContext } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { register } from 'node:module';
import type { RequestApproval } from '../approvals.js';
import { fixture, reset, Uri } from './vscode-fixture.js';

register(new URL('./vscode-loader.js', import.meta.url), import.meta.url);
// Static import would resolve vscode before the test loader is registered.
const { HostTools } = await import('../host-tools.js');

export { HostTools };

export const requestApproval: RequestApproval = async (prompt) => {
  fixture.warnings.push({
    message: prompt.title,
    detail: prompt.details,
    choices: ['Allow Once', 'Skip'],
  });
  const picked = fixture.onWarning ? await fixture.onWarning() : fixture.approval;
  return picked === 'Approve Once';
};

export async function setup(context: TestContext) {
  reset();
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'omp-host-tools-'));
  fixture.roots = [{ name: 'workspace', uri: Uri.file(cwd), index: 0 }];
  const abort = new AbortController();
  const tools = new HostTools(
    { normalize: async (_target, content) => content },
    {
      read: async () => 'first\nsecond\nthird',
      write: async () => {},
    },
    undefined,
    requestApproval,
  );
  context.after(async () => {
    await tools.finish();
    await rm(cwd, { recursive: true, force: true });
  });
  const scope = {
    sessionId: 'native',
    owner: 'local',
    cwd,
    signal: abort.signal,
    valid: () => true,
  };
  const request = {
    sessionId: 'native',
    command: process.execPath,
    args: ['-e', 'process.stdout.write("approved");'],
    env: [{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }],
  };
  return { tools, scope, request, abort, cwd };
}
