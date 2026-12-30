import assert from 'node:assert/strict';
import test from 'node:test';
import { transport } from './acp-fixture.js';
import { setup } from './extension-setup.js';

test('retry lifecycle notifications appear in the active turn', async (context) => {
  const host = await setup(context);
  await host.request({ type: 'connect' });
  const client = transport.client!;
  transport.onPrompt = async () => {
    client.handlers.retry?.({ type: 'start', params: { attempt: 1, maxAttempts: 2 } });
    const active = host
      .status()!
      .turns.at(-1)!
      .blocks.find((block) => block.id === 'retry');
    assert.match(active?.text ?? '', /Retrying \(attempt 1\/2\)/);
    client.handlers.retry?.({
      type: 'end',
      params: { success: false, finalError: 'provider down' },
    });
  };
  await host.request({ type: 'prompt', text: 'Retry' });
  const block = host
    .status()!
    .turns.at(-1)!
    .blocks.find((candidate) => candidate.id === 'retry');
  assert.equal(block?.title, 'Retry failed');
  assert.equal(block?.text, 'Retry failed: provider down');
});
