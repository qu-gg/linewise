import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { seedFile } from './vscode-fixture.js';
import { pendingApproval, setup } from './extension-setup.js';
import { OmpClient, transport } from './acp-fixture.js';

test('connect during a pending approval refuses before clearing grants or cards', async (context) => {
  const host = await setup(context);
  await host.request({ type: 'connect' });
  const target = path.join(path.dirname(host.root), 'approval-read.txt');
  seedFile(target, 'private');
  transport.onPrompt = async () => {
    await transport.client!.handlers.read!({
      sessionId: transport.client!.sessionId,
      path: target,
      line: 1,
      limit: 1,
    });
  };
  const pending = host.request({ type: 'prompt', text: 'Await read approval' });
  const card = await pendingApproval(host);
  await assert.rejects(host.request({ type: 'connect' }), /current operation/);
  assert.equal(host.status()!.approval?.id, card.id);
  await host.request({ type: 'cancel' });
  await pending;
});

test('disconnect settles a running prompt without retiring its in-flight tool', async (context) => {
  const host = await setup(context);
  await host.request({ type: 'connect' });
  const target = path.join(path.dirname(host.root), 'disconnect-read.txt');
  seedFile(target, 'private');
  let toolError: unknown;
  transport.onPrompt = async () => {
    try {
      await transport.client!.handlers.read!({
        sessionId: transport.client!.sessionId,
        path: target,
        line: 1,
        limit: 1,
      });
    } catch (error) {
      toolError = error;
    }
  };
  const pending = host.request({ type: 'prompt', text: 'Disconnect during read' });
  await pendingApproval(host);
  await host.request({ type: 'disconnect' });
  await pending;
  assert.equal(host.status()!.connected, false);
  assert.equal(host.status()!.busy, false);
  assert.doesNotMatch(String(toolError), /No active prompt/);
});

test('a failed disconnect releases the operation and later exit is unexpected', async (context) => {
  const host = await setup(context);
  await host.request({ type: 'connect' });
  const stop = OmpClient.prototype.stop;
  let first = true;
  context.mock.method(OmpClient.prototype, 'stop', async function (this: OmpClient) {
    if (first) {
      first = false;
      throw new Error('stop failed');
    }
    await stop.call(this);
  });
  await assert.rejects(host.request({ type: 'disconnect' }), /stop failed/);
  assert.equal(host.status()!.busy, false);
  transport.client!.handlers.closed?.();
  assert.match(host.status()!.error ?? '', /stopped unexpectedly/);
  await host.request({ type: 'disconnect' });
  assert.equal(host.status()!.connected, false);
});
