import test from 'node:test';
import assert from 'node:assert/strict';
import { dom, element, messages, turn, update } from './webview-setup.js';

const sample = [
  'But the Phase 2 numeric gate was not met:',
  '',
  'Gate: median $\\Delta E_{00} \\le 2.5$; mean measured 6.63.',
  'Luminance-equalized chromaticity $\\Delta E_{00}$: 2.74 — still above 2.5.',
  'Gate: 95th-percentile hue shift $\\le 3^\\circ$; max measured 27.24°.',
  'Mean median hue shift: 3.21°.',
].join('\n');

function answer(text: string) {
  return turn([{ id: 'answer', kind: 'text', text }]);
}

test('the measurement report renders inline TeX while prose stays Markdown', () => {
  update({ turns: [answer(sample)] });
  const math = dom.window.document.querySelectorAll('.markdown math');
  assert.equal(math.length, 3);
  assert.equal(math[0]!.querySelector('annotation')!.textContent, '\\Delta E_{00} \\le 2.5');
  assert.equal(math[1]!.querySelector('annotation')!.textContent, '\\Delta E_{00}');
  assert.equal(math[2]!.querySelector('annotation')!.textContent, '\\le 3^\\circ');
  assert.match(math[0]!.querySelector('mi')!.textContent!, /Δ/);
  const text = element('.markdown').textContent!;
  assert.match(text, /But the Phase 2 numeric gate was not met:/);
  assert.match(text, /mean measured 6\.63/);
  assert.equal(text.includes('$'), false);
});

test('code, escapes and currency remain literal', () => {
  update({
    turns: [
      answer(
        [
          'Inline `$not math$` and `$$also not$$` stay code.',
          '',
          '```text',
          'fenced $still not$ math',
          '```',
          '',
          'Escaped \\$escaped$ and costs $5 and $10 today.',
        ].join('\n'),
      ),
    ],
  });
  assert.equal(dom.window.document.querySelectorAll('.markdown math').length, 0);
  assert.equal(element('.markdown code').textContent, '$not math$');
  assert.match(element('.markdown pre code').textContent!, /fenced \$still not\$ math/);
  const text = element('.markdown').textContent!;
  assert.match(text, /\$escaped\$/);
  assert.match(text, /\$5 and \$10/);
});

test('malformed and trust-requiring TeX falls back to literal source', () => {
  update({
    turns: [
      answer(
        'Broken $\\frac{a$ and unsafe $\\href{javascript:alert(1)}{x}$ and $\\htmlClass{evil}{x}$ and $\\includegraphics{x}$.',
      ),
    ],
  });
  assert.equal(dom.window.document.querySelectorAll('.markdown math').length, 0);
  const text = element('.markdown').textContent!;
  assert.match(text, /Broken \$\\frac\{a\$/);
  assert.match(text, /\\href\{javascript:alert\(1\)\}\{x\}/);
  assert.match(text, /\\htmlClass\{evil\}\{x\}/);
  assert.match(text, /\\includegraphics\{x\}/);
  assert.equal(
    dom.window.document.querySelector('script, img, style, [onerror], [href^="javascript:"]'),
    null,
  );
});

test('links and raw HTML keep math delimiters literal', () => {
  update({
    turns: [answer('A [measure $x$](https://example.com) and <div>$y$</div> and <b>bold</b>.')],
  });
  assert.equal(dom.window.document.querySelectorAll('.markdown math').length, 0);
  const anchor = element<HTMLAnchorElement>('.markdown a[href="https://example.com"]');
  assert.equal(anchor.textContent, 'measure $x$');
  anchor.click();
  assert.deepEqual(messages.at(-1), { v: 1, type: 'link', href: 'https://example.com' });
  assert.match(element('.markdown').textContent!, /\$y\$/);
  assert.equal(dom.window.document.querySelector('.markdown div, .markdown b'), null);
});

test('display math renders a wide formula once across rerenders', () => {
  const text = [
    'Prefix',
    '',
    '$$\\begin{matrix} a & b & c & d & e & f & g & h \\\\ i & j & k & l & m & n & o & p \\\\ q & r & s & t & u & v & w & x \\end{matrix}$$',
    '',
    'Suffix',
  ].join('\n');
  update({ turns: [answer(text)] });
  const math = dom.window.document.querySelectorAll('.markdown math[display="block"]');
  assert.equal(math.length, 1);
  assert.equal(math[0]!.querySelectorAll('mtr').length, 3);
  assert.equal(math[0]!.querySelectorAll('mtd').length, 24);
  update({ turns: [answer(text)] });
  assert.equal(dom.window.document.querySelectorAll('.markdown math[display="block"]').length, 1);
  const rendered = element('.markdown').textContent!;
  assert.match(rendered, /Prefix/);
  assert.match(rendered, /Suffix/);
  assert.equal(rendered.includes('$$'), false);
});

test('sanitization strips markup injected through TeX text and commands', () => {
  update({
    turns: [
      answer(
        '$\\text{<img src=x onerror=alert(1)><script>bad()</script>}$ and $\\style{color:red}{x}$ and $\\text{</annotation><svg onload=bad()>}$',
      ),
    ],
  });
  assert.equal(
    dom.window.document.querySelector(
      '.markdown script, .markdown img, .markdown svg, .markdown [style], .markdown [onerror], .markdown [onload]',
    ),
    null,
  );
  const text = element('.markdown').textContent!;
  assert.match(text, /<img src=x onerror=alert\(1\)>/);
});
