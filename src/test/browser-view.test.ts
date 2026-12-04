import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { register } from 'node:module';

register(new URL('./vscode-loader.js', import.meta.url), import.meta.url);
const { BrowserView } = await import('../browser-view.js');
const vscode = await import('vscode');
const { installPanels, panels } = await import('./panel-fixture.js');
type BrowserMirror = import('../browser.js').BrowserMirror;

function mirror(pageId: string, title: string, url: string): BrowserMirror {
  return {
    pageId,
    title,
    url,
    data: 'iVBORw0KGgo=',
    mimeType: 'image/png',
    revision: 1,
    untrusted: true,
  };
}

function source(initial: BrowserMirror | undefined, sessionId = 'session-a') {
  let current = initial;
  let listener: (() => void) | undefined;
  return {
    sessionId,
    async mirror() {
      return current;
    },
    onDidChange(next: () => void) {
      listener = next;
      return () => {
        listener = undefined;
      };
    },
    set(value: BrowserMirror | undefined) {
      current = value;
      listener?.();
    },
  };
}

async function settle() {
  await delay(5);
}

test('owned browser panel renders the live page and revocation state', async (context) => {
  const browser = source(mirror('page-1', 'Fixture page', 'https://example.com/'));
  installPanels(context, vscode);
  const view = new BrowserView();
  context.after(() => view.dispose());
  await view.show(browser);
  const panel = panels[0]!;
  assert.equal(panel.viewType, 'omp.browser');
  assert.equal(panel.title, 'Fixture page (Owned Browser)');
  assert.match(panel.webview.html, /data:image\/png;base64,iVBORw0KGgo=/);
  assert.match(panel.webview.html, /https:\/\/example\.com\//);
  assert.match(panel.webview.html, /Fixture page/);
  assert.match(panel.webview.html, /Untrusted/);
  assert.match(panel.webview.html, /session-a/);
  browser.set(undefined);
  await settle();
  assert.match(panel.webview.html, /No owned browser page is open/);
  browser.set(mirror('page-2', 'Second page', 'https://example.com/two'));
  await settle();
  assert.match(panel.webview.html, /Second page/);
  assert.doesNotMatch(panel.webview.html, /Fixture page/);
});

test('owned browser panel follows focus and escapes page problems', async (context) => {
  const first = source(mirror('page-a', 'First', 'https://example.com/a'));
  const second = source(mirror('page-b', 'Second', 'https://example.com/b'), 'session-b');
  installPanels(context, vscode);
  const view = new BrowserView();
  context.after(() => view.dispose());
  await view.show(first);
  const panel = panels.at(-1)!;
  assert.match(panel.webview.html, /First/);
  view.bind(second);
  await settle();
  assert.match(panel.webview.html, /Second/);
  assert.doesNotMatch(panel.webview.html, /session-a/);
  first.set(undefined);
  await settle();
  assert.match(panel.webview.html, /Second/);
  second.mirror = async () => {
    throw new Error('<script>never-rendered</script>');
  };
  view.bind(undefined);
  view.bind(second);
  await settle();
  assert.match(panel.webview.html, /&lt;script&gt;never-rendered&lt;\/script&gt;/);
  assert.doesNotMatch(panel.webview.html, /<script>never-rendered<\/script>/);
});

test('owned browser panel is script-free and escapes reported metadata', async (context) => {
  const browser = source(mirror('page-1', '<b>Untrusted</b>', 'https://example.com/?q=<x>'));
  installPanels(context, vscode);
  const view = new BrowserView();
  context.after(() => view.dispose());
  await view.show(browser);
  const panel = panels.at(-1)!;
  assert.match(panel.webview.html, /Content-Security-Policy/);
  assert.match(panel.webview.html, /default-src 'none'/);
  assert.doesNotMatch(panel.webview.html, /<script/);
  assert.match(panel.webview.html, /&lt;b&gt;Untrusted&lt;\/b&gt;/);
  assert.match(panel.webview.html, /https:\/\/example\.com\/\?q=&lt;x&gt;/);
});
