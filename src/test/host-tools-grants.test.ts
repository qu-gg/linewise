import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { exchangeMutations } from '../mutations.js';
import { SessionGrants } from '../session-grants.js';
import { HostTools, setup } from './host-tools-setup.js';

test('shared grants bind to the exact active session and owner and reset on identity change', async (context) => {
  const { scope, cwd } = await setup(context);
  const grants = new SessionGrants();
  const tools = new HostTools(
    { normalize: async (_target, content) => content },
    { read: async () => '', write: async () => {} },
    undefined,
    undefined,
    undefined,
    grants,
  );
  tools.begin(scope);
  grants.grantRead();
  grants.grantWrite('all');
  assert.equal(grants.readAllowed(), true);
  assert.equal(grants.writeAllowed(`${cwd}/file.txt`, undefined), true);
  await tools.finish();
  tools.begin(scope);
  assert.equal(grants.readAllowed(), true);
  assert.equal(grants.writeAllowed(`${cwd}/file.txt`, undefined), true);
  await tools.finish();
  tools.begin({ ...scope, owner: 'other-owner' });
  assert.equal(grants.readAllowed(), false);
  grants.grantRead();
  await tools.finish();
  tools.begin(scope);
  assert.equal(grants.readAllowed(), false);
  await tools.finish();
});

test('session grants cannot authorize internal session artifacts or native private paths', async (context) => {
  const { scope, cwd } = await setup(context);
  const privateDir = path.join(cwd, 'private');
  const directory = path.join(privateDir, 'mutations');
  process.env.VS_OMP_ARTIFACTS_ROOT = privateDir;
  context.after(() => delete process.env.VS_OMP_ARTIFACTS_ROOT);
  const grants = new SessionGrants();
  const journal = {
    read: async () => '',
    write: async () => {},
    authorizeRead: async (target: string) => target,
    inspect: async () => '',
    delete: async () => {},
    move: async () => {},
  };
  const tools = new HostTools(
    { normalize: async (_target, content) => content },
    journal,
    directory,
    undefined,
    undefined,
    grants,
  );
  await tools.run(scope, async () => {
    grants.grantRead();
    grants.grantWrite('all');
    await assert.rejects(
      exchangeMutations(directory, [{ op: 'access', path: path.join(privateDir, 'secret.txt') }]),
      /internal session artifacts/,
    );
    await assert.rejects(
      exchangeMutations(directory, [
        {
          op: 'write',
          path: path.join(privateDir, 'secret.txt'),
          before: null,
          content: 'x',
        },
      ]),
      /internal session artifacts/,
    );
  });
});
