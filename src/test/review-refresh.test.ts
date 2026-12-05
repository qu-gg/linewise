import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './vscode-fixture.js';
import { setup } from './extension-setup.js';
import { ReviewJournal } from '../review.js';

test('a burst of document events coalesces into one bounded review refresh', async (context) => {
  const host = await setup(context);
  let refreshes = 0;
  context.mock.method(ReviewJournal.prototype, 'refresh', async () => {
    refreshes += 1;
  });
  for (let index = 0; index < 20; index++) fixture.listeners[0]!();
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(refreshes, 1);
  assert.equal(host.status()!.busy, false);
});
