import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { browserRequest, browserReason } from '../browser-policy.js';
import { OwnedBrowser } from '../browser.js';
import { engine } from './browser-fixture.js';

test('owned browser accepts bounded HTTP actions but no existing sessions or script execution', () => {
  const pageId = randomUUID();
  for (const input of [
    { action: 'open', url: 'http://127.0.0.1:8080/' },
    { action: 'read', pageId },
    { action: 'click', pageId, selector: 'button[type=submit]' },
    { action: 'click', pageId, selector: 'button[type=submit]', timeoutMs: 250 },
    { action: 'press', pageId, key: 'Tab' },
    { action: 'navigate', pageId, url: 'http://127.0.0.1:8080/', timeoutMs: 120000 },
    { action: 'show' },
    { action: 'show', pageId },
    { action: 'viewport', pageId, width: 420, height: 900 },
  ])
    assert.equal(browserRequest.safeParse(input).success, true);
  for (const input of [
    { action: 'open', url: 'file:///etc/passwd' },
    { action: 'open', url: 'https://user:password@example.com/' },
    { action: 'open', url: 'https://example.com/', profile: '/home/user' },
    { action: 'connect', endpoint: 'http://localhost:9222' },
    { action: 'evaluate', pageId, script: 'document.cookie' },
    { action: 'read', pageId: 'existing-tab' },
    { action: 'viewport', pageId, width: 9000, height: 900 },
    { action: 'click', pageId, selector: 'button', timeoutMs: 99 },
    { action: 'open', url: 'https://example.com/', timeoutMs: 120001 },
    { action: 'press', pageId, key: 'Meta' },
    { action: 'show', pageId: 'existing-tab' },
  ])
    assert.ok(browserReason(input));
  assert.equal(browserReason({ action: 'pages' }), undefined);
});

test('owned browser bounds interactions, reports candidates and keeps the page open', async (context) => {
  const { state } = engine(context);
  const browser = new OwnedBrowser({
    signal: new AbortController().signal,
    approve: async () => true,
  });
  context.after(() => browser.dispose());
  const invoke = async (input: unknown) => JSON.parse(await browser.execute(input));
  const { pageId } = await invoke({ action: 'open', url: 'https://example.com' });
  const call = (action: string, fields: Record<string, unknown> = {}) =>
    invoke({ action, pageId, ...fields });
  await assert.rejects(
    call('click', { selector: '.ambiguous', timeoutMs: 250 }),
    (error: Error) =>
      /matched 2 elements/.test(error.message) &&
      /exactly one/.test(error.message) &&
      /Candidates:/.test(error.message) &&
      /candidate 0/.test(error.message),
  );
  await call('click', { selector: '#exact', timeoutMs: 250 });
  assert.ok(state.actions.includes('click:250'));
  await call('press', { key: 'Tab' });
  assert.ok(state.actions.includes('press:Tab'));
  await assert.rejects(
    call('click', { selector: '#blocked', timeoutMs: 250 }),
    (error: Error) =>
      /timed out after 250 ms/.test(error.message) &&
      /#blocked/.test(error.message) &&
      /hidden/.test(error.message) &&
      /waiting for element to be visible/.test(error.message),
  );
  assert.ok((await call('read')).text.includes('Untrusted fixture'));
});
