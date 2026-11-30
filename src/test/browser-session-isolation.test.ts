import assert from 'node:assert/strict';
import test from 'node:test';
import { SessionBrowser } from '../browser.js';
import { engine } from './browser-fixture.js';

test('separate session browsers keep independent pages, owners and close authority', async (context) => {
  engine(context);
  const first = new SessionBrowser();
  const second = new SessionBrowser();
  context.after(() => Promise.all([first.revoke(), second.revoke()]));
  const firstPage = JSON.parse(
    await first.execute(
      'session-a/root',
      { action: 'open', url: 'https://example.com/a' },
      { signal: new AbortController().signal, approve: async () => true },
    ),
  );
  const secondPage = JSON.parse(
    await second.execute(
      'session-b/root',
      { action: 'open', url: 'https://example.com/b' },
      { signal: new AbortController().signal, approve: async () => true },
    ),
  );
  assert.notEqual(firstPage.pageId, secondPage.pageId);
  assert.equal(first.currentUrl(), 'https://example.com/a');
  assert.equal(second.currentUrl(), 'https://example.com/b');
  await assert.rejects(
    second.execute(
      'session-b/root',
      { action: 'read', pageId: firstPage.pageId },
      { signal: new AbortController().signal, approve: async () => true },
    ),
    /belongs to this session owner/,
  );
  await first.revoke();
  assert.equal(first.currentUrl(), undefined);
  assert.equal(second.currentUrl(), 'https://example.com/b');
  assert.equal(
    JSON.parse(
      await second.execute(
        'session-b/root',
        { action: 'pages' },
        { signal: new AbortController().signal, approve: async () => true },
      ),
    ).pages[0].pageId,
    secondPage.pageId,
  );
});
