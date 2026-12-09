import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { browserViewHtml } from '../browser-view-html.js';

function viewDom() {
  const sent: Array<Record<string, unknown>> = [];
  const errors: string[] = [];
  const dom = new JSDOM(
    browserViewHtml(
      {
        pageId: 'page-1',
        url: 'https://example.com/',
        title: 'Fixture',
        data: 'iVBORw0KGgo=',
        mimeType: 'image/png',
        revision: 3,
        untrusted: true,
      },
      'session-a',
      undefined,
      'abc',
    ),
    {
      runScripts: 'dangerously',
      pretendToBeVisual: true,
      beforeParse(window) {
        (window as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({
          postMessage: (message: Record<string, unknown>) => sent.push(message),
        });
        window.HTMLCanvasElement.prototype.getContext = (() => ({
          drawImage: () => {},
        })) as unknown as typeof window.HTMLCanvasElement.prototype.getContext;
        class FakeImage {
          naturalWidth = 1440;
          naturalHeight = 900;
          onload: (() => void) | undefined;
          onerror: (() => void) | undefined;
          set src(_value: string) {
            setTimeout(() => this.onload?.(), 0);
          }
        }
        window.Image = FakeImage as unknown as typeof window.Image;
      },
    },
  );
  dom.window.addEventListener('error', (event) => {
    errors.push(String((event as ErrorEvent).message ?? event));
  });
  return { dom, sent, errors };
}

test('browser view script boots and applies state', async () => {
  const { dom, sent, errors } = viewDom();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(errors, []);
  assert.equal(sent[0]?.type, 'ready');
  assert.match(dom.window.document.querySelector('#title')?.textContent ?? '', /Fixture/);

  dom.window.dispatchEvent(
    new dom.window.MessageEvent('message', {
      data: {
        type: 'state',
        pageId: 'page-1',
        revision: 4,
        title: 'Next page',
        url: 'https://example.com/next',
        data: 'iVBORw0KGgo=',
      },
    }),
  );
  assert.equal(dom.window.document.querySelector('#title')?.textContent, 'Next page');
  assert.match(
    dom.window.document.querySelector('#fallback')?.getAttribute('src') ?? '',
    /^data:image\/png;base64,/,
  );
  assert.deepEqual(errors, []);
  dom.window.close();
});

test('browser view script acknowledges a live frame', async () => {
  const { dom, sent, errors } = viewDom();
  await new Promise((resolve) => setTimeout(resolve, 0));
  dom.window.dispatchEvent(
    new dom.window.MessageEvent('message', {
      data: {
        type: 'frame',
        sequence: 9,
        data: 'frame-data',
        mimeType: 'image/jpeg',
        width: 1440,
        height: 900,
      },
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(sent.some((message) => message.type === 'frameAck' && message.sequence === 9));
  assert.deepEqual(errors, []);
  dom.window.close();
});

test('browser view opens find from the document', async () => {
  const { dom, errors } = viewDom();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const document = dom.window.document;
  const allowed = document.body.dispatchEvent(
    new dom.window.KeyboardEvent('keydown', {
      key: 'f',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  assert.equal(allowed, false);
  assert.ok(document.getElementById('findbar')?.classList.contains('open'));
  assert.equal(document.activeElement?.id, 'find-query');
  assert.deepEqual(errors, []);
  dom.window.close();
});
