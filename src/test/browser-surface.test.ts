import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { register } from 'node:module';

register(new URL('./vscode-loader.js', import.meta.url), import.meta.url);
const { fixture } = await import('./vscode-fixture.js');
const { BrowserView } = await import('../browser-surface.js');
const vscode = await import('vscode');
const { installPanels, panels } = await import('./panel-harness.js');
type BrowserMirror = import('../browser.js').BrowserMirror;
type BrowserPreview = import('../browser-live.js').BrowserPreview;
type BrowserUserAction = import('../browser-live.js').BrowserUserAction;
type BrowserFrame = import('../browser-live.js').BrowserFrame;
type BrowserActionStatus = import('../browser-live.js').BrowserActionStatus;
function messages(panel: { webview: { sent: unknown[] } }): Array<Record<string, any>> {
  return panel.webview.sent as Array<Record<string, any>>;
}

function mirror(pageId: string, title: string, url: string): BrowserMirror {
  return {
    pageId,
    title,
    url,
    data: 'iVBORw0KGgo=',
    mimeType: 'image/png',
    revision: 3,
    untrusted: true,
  };
}

const preview: BrowserPreview = {
  pageId: 'page-1',
  url: 'https://example.com/',
  selector: '#save',
  tag: 'button',
  role: 'button',
  label: 'Save',
  text: 'Save',
  revision: 3,
  untrusted: true,
};

function source(initial: BrowserMirror | undefined, sessionId = 'session-a') {
  let current = initial;
  let listener: (() => void) | undefined;
  let actionListener: ((status: BrowserActionStatus) => void) | undefined;
  let stopped = 0;
  const actions: BrowserUserAction[] = [];
  const frames: Array<(frame: BrowserFrame) => void | Promise<void>> = [];
  return {
    sessionId,
    actions,
    get stopped() {
      return stopped;
    },
    async mirror() {
      return current;
    },
    onDidChange(next: () => void) {
      listener = next;
      return () => {
        listener = undefined;
      };
    },
    onDidAction(next: (status: BrowserActionStatus) => void) {
      actionListener = next;
      return () => {
        actionListener = undefined;
      };
    },
    async startFrames(_pageId: string, next: (frame: BrowserFrame) => void | Promise<void>) {
      frames.push(next);
      return async () => {
        stopped += 1;
      };
    },
    async interact(action: BrowserUserAction) {
      actions.push(action);
    },
    async preview(action: BrowserUserAction) {
      actions.push(action);
      return preview;
    },
    async selection() {
      return 'Selected page text';
    },
    async accessibility(pageId: string) {
      return { pageId, text: 'button: Save', nodes: 1, revision: 3, untrusted: true as const };
    },
    set(value: BrowserMirror | undefined) {
      current = value;
      listener?.();
    },
    emitAction(status: BrowserActionStatus) {
      actionListener?.(status);
    },
    emitFrame(frame: BrowserFrame) {
      return frames.at(-1)?.(frame);
    },
  };
}

async function settle() {
  await delay(8);
}

test('owned browser surface exposes a scripted canvas, frames, input and pick-to-chat', async (context) => {
  const browser = source(mirror('page-1', '<b>Fixture</b>', 'https://example.com/?q=<x>'));
  installPanels(context, vscode);
  const attached: Array<{ kind?: string; uri: string; text: string }> = [];
  let focused = 0;
  const view = new BrowserView({
    attach: async (snapshot) => {
      attached.push(snapshot);
    },
    focusChat: async () => {
      focused += 1;
    },
  });
  context.after(() => view.dispose());
  await view.show(browser);
  const panel = panels[0]!;
  assert.equal(panel.viewType, 'omp.browser');
  assert.equal(panel.title, '<b>Fixture</b> (Owned Browser)');
  assert.match(panel.webview.html, /<canvas id="canvas"/);
  assert.match(panel.webview.html, /script-src 'nonce-[a-f0-9]+'/);
  assert.match(panel.webview.html, /data:image\/png;base64,iVBORw0KGgo=/);
  assert.match(panel.webview.html, /Shared with agent/);
  assert.match(panel.webview.html, /&lt;b&gt;Fixture&lt;\/b&gt;/);
  assert.doesNotMatch(panel.webview.html, /<b>Fixture<\/b>/);
  assert.equal(messages(panel)[0]?.type, 'state');

  panel.receive({ type: 'click', x: 20, y: 30, revision: 3 });
  panel.receive({
    type: 'key',
    key: 'a',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    revision: 3,
  });
  await settle();
  assert.deepEqual(
    browser.actions.map((action) => action.action),
    ['click', 'key'],
  );
  assert.equal(browser.actions[0]?.pageId, 'page-1');
  assert.equal(browser.actions[0]?.revision, 3);
  panel.receive({ type: 'click', x: 1, y: 1, revision: 2 });
  await settle();
  assert.equal(browser.actions.length, 2);

  panel.receive({ type: 'pick', x: 10, y: 10, revision: 3 });
  await settle();
  const previewMessage = messages(panel).find((message) => message.type === 'preview');
  assert.ok(previewMessage);
  assert.equal(previewMessage.label, 'Save');
  panel.receive({ type: 'addToChat', token: previewMessage.token });
  await settle();
  assert.equal(attached.length, 1);
  assert.equal(attached[0]?.kind, 'browser');
  assert.equal(attached[0]?.uri, 'https://example.com/');
  assert.match(attached[0]?.text ?? '', /Selector: #save/);
  assert.equal(focused, 1);

  panel.receive({ type: 'addToChat', token: '00000000-0000-4000-8000-000000000000' });
  await settle();
  assert.equal(attached.length, 1);
  assert.ok(messages(panel).some((message) => message.type === 'notice'));

  browser.emitAction({
    pageId: 'page-1',
    action: 'click',
    phase: 'start',
    selector: '#save',
    rect: { x: 1, y: 2, width: 3, height: 4 },
  });
  await settle();
  assert.ok(messages(panel).some((message) => message.type === 'status'));

  panel.change(false);
  await settle();
  assert.equal(browser.stopped, 1);
});

test('owned browser surface renders the JPEG live-view mirror', async (context) => {
  const jpeg = {
    ...mirror('page-j', 'JPEG', 'https://example.com/'),
    mimeType: 'image/jpeg' as const,
  };
  const browser = source(jpeg);
  installPanels(context, vscode);
  const view = new BrowserView();
  context.after(() => view.dispose());
  await view.show(browser);
  const panel = panels.at(-1)!;
  assert.match(panel.webview.html, /data:image\/jpeg;base64,iVBORw0KGgo=/);
  assert.match(panel.webview.html, /id="zoom"/);
  assert.match(panel.webview.html, /2560×1440/);
});

test('owned browser surface acknowledges frames for the live canvas', async (context) => {
  const browser = source(mirror('page-1', 'Fixture', 'https://example.com/'));
  installPanels(context, vscode);
  const view = new BrowserView();
  context.after(() => view.dispose());
  await view.show(browser);
  const panel = panels.at(-1)!;
  const emitted = browser.emitFrame({
    pageId: 'page-1',
    url: 'https://example.com/',
    title: 'Fixture',
    data: 'frame-data',
    mimeType: 'image/jpeg',
    width: 1440,
    height: 900,
    revision: 3,
    untrusted: true,
  });
  await settle();
  const frame = messages(panel).find((message) => message.type === 'frame');
  assert.ok(frame);
  panel.receive({ type: 'frameAck', sequence: frame.sequence });
  await emitted;
});

test('owned browser surface maps navigation and viewport controls', async (context) => {
  const browser = source(mirror('page-1', 'Fixture', 'https://example.com/'));
  installPanels(context, vscode);
  const view = new BrowserView();
  context.after(() => view.dispose());
  await view.show(browser);
  const panel = panels.at(-1)!;
  for (const type of ['back', 'forward', 'reload'] as const) panel.receive({ type, revision: 3 });
  panel.receive({ type: 'viewport', revision: 3, width: 1920, height: 1080 });
  await settle();
  assert.deepEqual(
    browser.actions.map((action) => action.action),
    ['back', 'forward', 'reload', 'viewport'],
  );
  assert.deepEqual(browser.actions.at(-1), {
    action: 'viewport',
    pageId: 'page-1',
    revision: 3,
    width: 1920,
    height: 1080,
  });
});

test('owned browser surface routes text, clipboard, find and accessibility', async (context) => {
  const browser = source(mirror('page-1', 'Fixture', 'https://example.com/'));
  installPanels(context, vscode);
  const view = new BrowserView();
  context.after(() => view.dispose());
  await view.show(browser);
  const panel = panels.at(-1)!;
  assert.match(panel.webview.html, /id="findbar"/);
  assert.match(panel.webview.html, /id="ax"/);
  assert.match(panel.webview.html, /id="ime"/);
  assert.match(panel.webview.html, /compositionend/);
  panel.receive({ type: 'text', text: 'typed text', revision: 3 });
  panel.receive({ type: 'drag', x1: 1, y1: 2, x2: 30, y2: 40, revision: 3 });
  panel.receive({ type: 'find', query: 'fixture', direction: 'first', revision: 3 });
  await settle();
  assert.deepEqual(
    browser.actions.map((action) => action.action),
    ['text', 'drag', 'find'],
  );
  fixture.clipboard = 'pasted text';
  panel.receive({ type: 'paste', revision: 3 });
  await settle();
  assert.deepEqual(browser.actions.at(-1), {
    action: 'text',
    pageId: 'page-1',
    revision: 3,
    text: 'pasted text',
  });
  panel.receive({ type: 'copySelection', revision: 3 });
  await settle();
  assert.equal(fixture.clipboard, 'Selected page text');
  panel.receive({ type: 'accessibility', revision: 3 });
  await settle();
  assert.ok(messages(panel).some((message) => message.type === 'accessibility'));
  fixture.clipboard = 'stale';
  panel.receive({ type: 'copySelection', revision: 2 });
  await settle();
  assert.equal(fixture.clipboard, 'stale');
  assert.ok(
    messages(panel).some(
      (message) =>
        message.type === 'notice' &&
        message.message === 'The browser page changed; retry from the current frame.',
    ),
  );
  browser.selection = async () => '';
  fixture.clipboard = 'kept';
  panel.receive({ type: 'copySelection', revision: 3 });
  await settle();
  assert.equal(fixture.clipboard, 'kept');
  assert.ok(
    messages(panel).some(
      (message) => message.type === 'notice' && message.message === 'No page text is selected.',
    ),
  );
  fixture.clipboard = '';
  const beforeEmptyPaste = browser.actions.length;
  panel.receive({ type: 'paste', revision: 3 });
  await settle();
  assert.equal(browser.actions.length, beforeEmptyPaste);
  assert.ok(
    messages(panel).some(
      (message) => message.type === 'notice' && message.message === 'The clipboard is empty.',
    ),
  );
});

test('owned browser surface clears on revocation and escapes reported problems', async (context) => {
  const browser = source(mirror('page-1', 'Fixture', 'https://example.com/'));
  installPanels(context, vscode);
  const view = new BrowserView();
  context.after(() => view.dispose());
  await view.show(browser);
  const panel = panels.at(-1)!;
  browser.set(undefined);
  await settle();
  assert.match(panel.webview.html, /No owned browser page is open/);
  assert.ok(messages(panel).some((message) => message.pageId === undefined));

  browser.mirror = async () => {
    throw new Error('<script>never-rendered</script>');
  };
  view.bind(undefined);
  view.bind(browser);
  await settle();
  assert.match(panel.webview.html, /&lt;script&gt;never-rendered&lt;\/script&gt;/);
  assert.doesNotMatch(panel.webview.html, /<script>never-rendered<\/script>/);
});

test('owned browser surface follows focus and ignores malformed input', async (context) => {
  const first = source(mirror('page-a', 'First', 'https://example.com/a'));
  const second = source(mirror('page-b', 'Second', 'https://example.com/b'), 'session-b');
  installPanels(context, vscode);
  const view = new BrowserView();
  context.after(() => view.dispose());
  await view.show(first);
  const panel = panels.at(-1)!;
  view.bind(second);
  await settle();
  assert.match(panel.webview.html, /Second/);
  assert.doesNotMatch(panel.webview.html, /session-a/);
  panel.receive({ type: 'click', x: 1, y: 1, revision: 3, extra: true });
  panel.receive({ type: 'unknown' });
  await settle();
  assert.equal(second.actions.length, 0);
});

test('browser attachments keep the URL and selector but no form value', async () => {
  const { browserContextSnapshot } = await import('../context.js');
  const attachment = browserContextSnapshot(preview);
  assert.equal(attachment.kind, 'browser');
  assert.equal(attachment.uri, 'https://example.com/');
  assert.match(attachment.text, /Selector: #save/);
  assert.match(attachment.text, /Text:\nSave/);
  assert.doesNotMatch(attachment.text, /password|NEVER|value=/i);
});
