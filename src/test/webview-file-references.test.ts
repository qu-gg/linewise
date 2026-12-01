import test from 'node:test';
import assert from 'node:assert/strict';
import { dom, element, messages, turn, update } from './webview-setup.js';

function answer(text: string) {
  return turn([{ id: 'answer', kind: 'text', text }]);
}

test('inline code file references render as links and open the workspace target', () => {
  update({
    turns: [answer('See `src/foo.ts:12:3`, `README.md`, and `media/My File.ts` for the details.')],
  });
  const links = dom.window.document.querySelectorAll<HTMLAnchorElement>(
    '.markdown a.file-reference',
  );
  assert.equal(links.length, 3);
  assert.equal(links[0]!.textContent, 'foo.ts:12:3');
  assert.equal(links[0]!.getAttribute('href'), '#file:src/foo.ts:12:3');
  assert.equal(links[0]!.getAttribute('title'), 'src/foo.ts');
  assert.ok(links[0]!.querySelector('.seti-icon.seti-typescript'));
  assert.equal(links[0]!.querySelector('.seti-icon')?.getAttribute('data-icon')?.length, 1);
  assert.equal(links[0]!.querySelector('.seti-icon')?.getAttribute('aria-hidden'), 'true');
  assert.equal(links[0]!.querySelector('.file-reference-location')?.textContent, ':12:3');
  assert.equal(links[1]!.textContent, 'README.md');
  assert.ok(links[1]!.querySelector('.seti-icon.seti-info'));
  assert.equal(links[2]!.textContent, 'My File.ts');
  assert.ok(links[2]!.querySelector('.seti-icon.seti-typescript'));
  assert.equal(links[2]!.getAttribute('title'), 'media/My File.ts');
  assert.equal(links[2]!.getAttribute('href'), '#file:media/My File.ts');
  links[0]!.click();
  assert.deepEqual(messages.at(-1), {
    v: 1,
    type: 'link',
    href: '#file:src/foo.ts:12:3',
  });
});

test('file icons use the longest extension match and the Seti fallback', () => {
  update({ turns: [answer('See `unknown.xyz` and `foo.test.ts`.')] });
  const links = dom.window.document.querySelectorAll<HTMLAnchorElement>(
    '.markdown a.file-reference',
  );
  assert.equal(links.length, 2);
  assert.ok(links[0]!.querySelector('.seti-icon.seti-default'));
  assert.ok(links[1]!.querySelector('.seti-icon.seti-typescript_1'));
});

test('non-file code, fenced code, link labels and remote URLs stay untouched', () => {
  update({
    turns: [
      answer(
        [
          'Commands `npm run check`, versions `1.2`, globs `src/*.ts`, anchors `src/foo.ts#L2`, and URLs `https://example.com/a.ts` stay code.',
          '',
          '```text',
          '`src/fenced.ts`',
          '```',
          '',
          'A [link `src/linked.ts`](https://example.com) stays a normal link.',
        ].join('\n'),
      ),
    ],
  });
  assert.equal(dom.window.document.querySelectorAll('.markdown a.file-reference').length, 0);
  assert.equal(element('.markdown pre code').textContent?.trim(), '`src/fenced.ts`');
  const link = element<HTMLAnchorElement>('.markdown a[href="https://example.com"]');
  assert.equal(link.textContent, 'link src/linked.ts');
  link.click();
  assert.deepEqual(messages.at(-1), { v: 1, type: 'link', href: 'https://example.com' });
});
