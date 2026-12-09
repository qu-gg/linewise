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

test('session browser mirror stays bounded, current and change-driven', async (context) => {
  const { state } = engine(context);
  const browser = new SessionBrowser();
  context.after(() => browser.revoke());
  let changes = 0;
  const unsubscribe = browser.onDidChange(() => {
    changes += 1;
  });
  context.after(unsubscribe);
  const page = JSON.parse(
    await browser.execute(
      'session-a/root',
      { action: 'open', url: 'https://example.com/' },
      { signal: new AbortController().signal, approve: async () => true },
    ),
  );
  assert.equal(changes, 1);
  const mirror = await browser.mirror();
  assert.equal(mirror?.pageId, page.pageId);
  assert.equal(mirror?.url, 'https://example.com/');
  assert.equal(mirror?.title, 'Fixture');
  assert.equal(mirror?.data, state.image.toString('base64'));
  assert.equal(mirror?.mimeType, 'image/jpeg');
  assert.equal(mirror?.untrusted, true);
  assert.equal(mirror?.revision, 1);
  state.image = Buffer.alloc(512 * 1024 + 1);
  assert.equal((await browser.mirror())?.data, state.image.toString('base64'));
  state.image = Buffer.alloc(8 * 1024 * 1024 + 1);
  await assert.rejects(browser.mirror(), /8 MiB/);
  state.image = Buffer.from('unit image');
  await browser.execute(
    'session-a/root',
    { action: 'close', pageId: page.pageId },
    { signal: new AbortController().signal, approve: async () => true },
  );
  assert.equal(await browser.mirror(), undefined);
  assert.equal(changes, 2);
  await browser.revoke();
  assert.equal(changes, 4);
});
