import test from 'node:test';
import assert from 'node:assert/strict';
import { dom, element, messages, remembered, turn, update } from './webview-setup.js';

const png = 'iVBORw0KGgoBAgM=';
const image = {
  id: 'image:one',
  kind: 'image',
  text: '',
  title: 'Screenshot',
  image: { mimeType: 'image/png', data: png },
};

test('completed agent images collapse with the rest of the turn', () => {
  update({ turns: [turn([image])] });
  assert.equal(element<HTMLDetailsElement>('.activity').open, false);
  const figure = element('.agent-image');
  assert.equal(figure.getAttribute('data-image-block'), 'image:one');
  const rendered = element<HTMLImageElement>('.agent-image img');
  assert.equal(rendered.getAttribute('src'), `data:image/png;base64,${png}`);
  assert.equal(rendered.alt, 'Screenshot');
  assert.match(figure.textContent!, /Screenshot/);
  assert.match(figure.textContent!, /PNG/);
  const open = element<HTMLButtonElement>('.image-open');
  assert.equal(open.textContent?.trim(), 'Open');
  open.focus();
  assert.equal(dom.window.document.activeElement, open);
  assert.equal(open.tabIndex, 0);
  open.click();
  assert.deepEqual(messages.at(-1), { v: 1, type: 'openImage', id: 'image:one' });
  assert.equal(dom.window.document.querySelectorAll('.agent-image img').length, 1);
});

test('a running image activity stays open', () => {
  update({ turns: [{ ...turn([image]), status: 'running' }] });
  assert.equal(element<HTMLDetailsElement>('.activity').open, true);
});

test('an explicitly expanded activity stays open when the image rerenders', async () => {
  update({ turns: [turn([image])] });
  assert.equal(element<HTMLDetailsElement>('.activity').open, false);
  element('.activity > summary').click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(remembered.expanded?.turn, true);
  update({ turns: [turn([image])] });
  assert.equal(element<HTMLDetailsElement>('.activity').open, true);
});

test('invalid image blocks render an escaped note instead of an image', () => {
  update({
    turns: [
      turn([
        {
          id: 'image:bad',
          kind: 'image',
          text: '',
          title: 'Bad image',
          note: 'Image omitted: <b>invalid</b>',
        },
      ]),
    ],
  });
  const note = element('.image-note');
  assert.equal(note.getAttribute('role'), 'note');
  assert.match(note.textContent!, /Image omitted: <b>invalid<\/b>/);
  assert.equal(dom.window.document.querySelector('.agent-image img'), null);
});

test('Markdown cannot create images from external or data URIs', () => {
  update({
    turns: [
      turn([
        {
          id: 'answer',
          kind: 'text',
          text: '![remote](https://example.com/x.png) ![inline](data:image/png;base64,iVBORw0KGgoBAgM=)',
        },
      ]),
    ],
  });
  assert.equal(dom.window.document.querySelector('.markdown img'), null);
  assert.equal(dom.window.document.querySelectorAll('img').length, 0);
});
