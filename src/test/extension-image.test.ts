import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, Uri } from './vscode-fixture.js';
import { setup } from './extension-setup.js';
import { transport } from './acp-fixture.js';

test('agent images persist with the turn and open through a validated opaque block id', async (context) => {
  const host = await setup(context);
  await host.request({ type: 'connect' });
  const client = transport.client!;
  const png = 'iVBORw0KGgoBAgM=';
  transport.onPrompt = async () => {
    await client.handlers.update({
      sessionId: client.sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'screenshot',
        content: { type: 'image', mimeType: 'image/png', data: png },
      },
    });
  };
  await host.request({ type: 'prompt', text: 'Show the screenshot' });
  const block = host.status()!.turns[0]!.blocks.find((candidate) => candidate.kind === 'image');
  assert.ok(block);
  assert.deepEqual(block.image, { mimeType: 'image/png', data: png });

  await assert.rejects(
    host.request({ type: 'openImage', id: 'image:foreign' }),
    /no longer available/,
  );
  await host.request({ type: 'openImage', id: 'image:agent:screenshot' });
  const call = fixture.commandCalls.at(-1)!;
  assert.equal(call.id, 'vscode.open');
  const uri = call.args[0] as Uri;
  assert.equal(uri.scheme, 'omp-image');
  assert.match(uri.path, /\.png$/);
});
