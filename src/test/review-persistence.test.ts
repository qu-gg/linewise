import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { seedFile } from './vscode-fixture.js';
import { setup } from './extension-setup.js';
import { transport } from './acp-fixture.js';

test('multiple review writes in one turn are flushed on settlement', async (context) => {
  const host = await setup(context);
  await host.request({ type: 'connect' });
  const targets = ['one', 'two', 'three'].map((name) => path.join(host.root, `${name}.txt`));
  for (const target of targets) seedFile(target, 'before\n');
  transport.onPrompt = async () => {
    for (const target of targets)
      await transport.client!.handlers.write({
        sessionId: transport.client!.sessionId,
        path: target,
        content: 'after\n',
      });
  };
  await host.request({ type: 'prompt', text: 'Stage three writes' });
  const deadline = Date.now() + 3000;
  let changes: unknown[] = [];
  while (Date.now() < deadline) {
    const saved = JSON.parse(await readFile(path.join(host.storage, 'state.json'), 'utf8'));
    changes = saved.changes;
    if (changes.length === 3) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(changes.length, 3);
  assert.deepEqual(host.storedState!().changes.length, 3);
});
