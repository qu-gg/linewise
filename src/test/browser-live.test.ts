import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { OwnedBrowser, SessionBrowser } from '../browser.js';
import type { BrowserActionStatus, BrowserFrame } from '../browser-live.js';
import { engine } from './browser-fixture.js';

async function opened(context: Parameters<typeof engine>[0]) {
  const { state } = engine(context);
  const statuses: BrowserActionStatus[] = [];
  const browser = new OwnedBrowser({
    signal: new AbortController().signal,
    approve: async () => true,
    action: (status) => statuses.push(status),
  });
  context.after(() => browser.dispose());
  const page = JSON.parse(
    await browser.execute({ action: 'open', url: 'https://example.com/' }),
  ) as { pageId: string };
  return { browser, page, state, statuses };
}

test('user input reaches the owned page without agent consent', async (context) => {
  const { browser, page, state } = await opened(context);
  await browser.interactUser({ action: 'click', pageId: page.pageId, revision: 0, x: 12, y: 34 });
  await browser.interactUser({
    action: 'scroll',
    pageId: page.pageId,
    revision: 0,
    x: 1,
    y: 2,
    deltaX: 0,
    deltaY: 80,
  });
  await browser.interactUser({
    action: 'key',
    pageId: page.pageId,
    revision: 0,
    key: 'a',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
  });
  await browser.interactUser({
    action: 'viewport',
    pageId: page.pageId,
    revision: 0,
    width: 420,
    height: 800,
  });
  assert.deepEqual(state.actions, ['click:12,34', 'move:1,2', 'wheel:0,80', 'type:a', 'viewport']);
  await assert.rejects(
    browser.interactUser({ action: 'click', pageId: page.pageId, revision: 0, x: NaN, y: 1 }),
    /Unsupported|invalid|number/i,
  );
});

test('user text, drag and find reach the owned page', async (context) => {
  const { browser, page, state } = await opened(context);
  await browser.interactUser({
    action: 'text',
    pageId: page.pageId,
    revision: 0,
    text: 'typed text',
  });
  await browser.interactUser({
    action: 'drag',
    pageId: page.pageId,
    revision: 0,
    x1: 1,
    y1: 2,
    x2: 30,
    y2: 40,
  });
  await browser.interactUser({
    action: 'find',
    pageId: page.pageId,
    revision: 0,
    query: 'fixture',
    direction: 'first',
  });
  await browser.interactUser({
    action: 'find',
    pageId: page.pageId,
    revision: 0,
    query: '',
    direction: 'stop',
  });
  assert.deepEqual(state.actions, [
    'insert:typed text',
    'move:1,2',
    'down',
    'move:30,40',
    'up',
    'find:fixture',
    'find:stop',
  ]);
});

test('selection, accessibility and find fallback stay bounded to the page', async (context) => {
  const { browser, page, state } = await opened(context);
  assert.equal(await browser.selection(page.pageId), 'fixture selection');
  const tree = await browser.accessibility(page.pageId);
  assert.equal(tree.text, 'button: Save');
  assert.equal(tree.nodes, 1);
  state.failFind = true;
  await browser.interactUser({
    action: 'find',
    pageId: page.pageId,
    revision: 0,
    query: 'fallback',
    direction: 'first',
  });
  assert.ok(state.actions.includes('find-fallback'));
});

test('agent actions publish bounded status with target bounds', async (context) => {
  const { browser, page, statuses } = await opened(context);
  await browser.execute({ action: 'click', pageId: page.pageId, selector: '#save' });
  const click = statuses.filter((status) => status.action === 'click');
  assert.deepEqual(
    click.map((status) => status.phase),
    ['start', 'end'],
  );
  assert.equal(click[0]?.pageId, page.pageId);
  assert.equal(click[0]?.selector, '#save');
  assert.deepEqual(click[0]?.rect, { x: 1, y: 2, width: 30, height: 40 });
});

test('session browser rejects stale user input after an action changes the revision', async (context) => {
  const { state } = engine(context);
  const browser = new SessionBrowser();
  context.after(() => browser.revoke());
  const page = JSON.parse(
    await browser.execute(
      'session-a/root',
      { action: 'open', url: 'https://example.com/' },
      { signal: new AbortController().signal, approve: async () => true },
    ),
  ) as { pageId: string };
  const mirror = await browser.mirror();
  assert.equal(mirror?.revision, 1);
  await assert.rejects(
    browser.interact({
      action: 'click',
      pageId: page.pageId,
      revision: mirror!.revision - 1,
      x: 1,
      y: 1,
    }),
    /changed/,
  );
  await browser.interact({
    action: 'click',
    pageId: page.pageId,
    revision: mirror!.revision,
    x: 1,
    y: 1,
  });
  assert.ok(state.actions.includes('click:1,1'));
});

test('frame streaming is acknowledged and stops with the stream', async (context) => {
  const { browser, page, state } = await opened(context);
  const frames: BrowserFrame[] = [];
  const stop = await browser.startFrames(page.pageId, (frame) => {
    frames.push(frame);
  });
  const current = state.pages[0]!;
  current.cdp.emit('Page.screencastFrame', {
    data: 'frame-data',
    sessionId: 1,
    metadata: { deviceWidth: 1100, deviceHeight: 800, pageScaleFactor: 1 },
  });
  await delay(10);
  assert.equal(frames.length, 1);
  assert.equal(frames[0]?.width, 1100);
  assert.equal(frames[0]?.height, 800);
  assert.ok(state.actions.includes('screencast-start'));
  await stop();
  assert.ok(state.actions.includes('screencast-stop'));
});

test('frame streaming keeps frames above the old 512 KiB budget but below the raised cap', async (context) => {
  const { browser, page, state } = await opened(context);
  const frames: BrowserFrame[] = [];
  const stop = await browser.startFrames(page.pageId, (frame) => {
    frames.push(frame);
  });
  const current = state.pages[0]!;
  current.cdp.emit('Page.screencastFrame', {
    data: 'x'.repeat(1_000_000),
    sessionId: 1,
    metadata: { deviceWidth: 1440, deviceHeight: 900, pageScaleFactor: 1 },
  });
  await delay(10);
  assert.equal(frames.length, 1);
  current.cdp.emit('Page.screencastFrame', {
    data: 'x'.repeat(4_000_001),
    sessionId: 2,
    metadata: { deviceWidth: 1440, deviceHeight: 900, pageScaleFactor: 1 },
  });
  await delay(10);
  assert.equal(frames.length, 1);
  await stop();
});
