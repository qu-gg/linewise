import DOMPurify from 'dompurify';
import katex from 'katex';
import { marked } from 'marked';
import { escapeHtml } from './escape-html.js';
import { fileReference, fileReferenceValue } from './file-references.js';

const MARKDOWN_CACHE = new Map();
const MAX_MARKDOWN_CACHE = 64;
const MAX_MATH_EXPRESSIONS = 200;
const MAX_MATH_LENGTH = 2048;
// KaTeX marks trust-disallowed commands with this color. It is only read to
// reject the expression; the value itself never reaches the rendered output.
const KATEX_ERROR_COLOR = '#000001';
const KATEX_OPTIONS = Object.freeze({
  output: 'mathml',
  throwOnError: true,
  trust: false,
  strict: false,
  maxExpand: 100,
  maxSize: 50,
  errorColor: KATEX_ERROR_COLOR,
});

// KaTeX renders these commands as unsupported markup when trust is disabled.
// Detect them first so the expression falls back to literal TeX instead.
const TRUST_REQUIRED = /\\(?:href|url|includegraphics|html[A-Za-z]*)\b/;
const ESCAPABLE = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;

const MATHML_TAGS = [
  'annotation',
  'maction',
  'maligngroup',
  'malignmark',
  'math',
  'menclose',
  'merror',
  'mfenced',
  'mfrac',
  'mglyph',
  'mi',
  'mlabeledtr',
  'mlongdiv',
  'mmultiscripts',
  'mn',
  'mo',
  'mover',
  'mpadded',
  'mphantom',
  'mprescripts',
  'mroot',
  'mrow',
  'ms',
  'mscarries',
  'mscarry',
  'msgroup',
  'msline',
  'mspace',
  'msqrt',
  'msrow',
  'mstack',
  'mstyle',
  'msub',
  'msubsup',
  'msup',
  'mtable',
  'mtd',
  'mtext',
  'mtr',
  'munder',
  'munderover',
  'none',
  'semantics',
];

const MATHML_ATTRIBUTES = [
  'accent',
  'accentunder',
  'align',
  'bevelled',
  'close',
  'columnalign',
  'columnlines',
  'columnspacing',
  'columnwidth',
  'denomalign',
  'depth',
  'dir',
  'display',
  'displaystyle',
  'encoding',
  'equalcolumns',
  'equalrows',
  'fence',
  'form',
  'frame',
  'framespacing',
  'height',
  'largeop',
  'length',
  'linethickness',
  'lspace',
  'mathbackground',
  'mathcolor',
  'mathsize',
  'mathvariant',
  'maxsize',
  'minsize',
  'movablelimits',
  'notation',
  'numalign',
  'open',
  'rowalign',
  'rowlines',
  'rowspacing',
  'rspace',
  'scriptlevel',
  'scriptminsize',
  'scriptsizemultiplier',
  'selection',
  'separator',
  'separators',
  'side',
  'stackalign',
  'stretchy',
  'subscriptshift',
  'superscriptshift',
  'symmetric',
  'voffset',
  'width',
  'xmlns',
];

const SANITIZE = {
  ALLOWED_TAGS: [
    'p',
    'br',
    'hr',
    'pre',
    'code',
    'blockquote',
    'strong',
    'em',
    'del',
    'ul',
    'ol',
    'li',
    'a',
    'h1',
    'h2',
    'h3',
    'h4',
    'table',
    'thead',
    'tbody',
    'tr',
    'th',
    'td',
    'span',
    ...MATHML_TAGS,
  ],
  ALLOWED_ATTR: ['href', 'title', 'class', 'data-icon', 'aria-hidden', ...MATHML_ATTRIBUTES],
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
};

function escapedEnd(text, index) {
  return text[index] === '\\' && ESCAPABLE.test(text[index + 1] ?? '') ? index + 2 : 0;
}

function fenceCloses(text, line, marker, run) {
  let cursor = line + 1;
  let spaces = 0;
  while (spaces < 4 && text[cursor] === ' ') {
    cursor++;
    spaces++;
  }
  if (spaces > 3) return 0;
  let length = 0;
  while (text[cursor + length] === marker) length++;
  if (length < run) return 0;
  let after = cursor + length;
  while (text[after] === ' ' || text[after] === '\t') after++;
  return after >= text.length || text[after] === '\n' ? after : 0;
}

function fenceOpening(text, index) {
  if (index > 0 && text[index - 1] !== '\n') return null;
  let cursor = index;
  let indent = 0;
  while (indent < 4 && text[cursor] === ' ') {
    cursor++;
    indent++;
  }
  if (indent > 3) return null;
  const marker = text[cursor];
  if (marker !== '`' && marker !== '~') return null;
  let run = 0;
  while (text[cursor + run] === marker) run++;
  return run >= 3 ? { marker, run, start: cursor + run } : null;
}

function fenceEnd(text, index) {
  const opening = fenceOpening(text, index);
  if (!opening) return 0;
  let line = text.indexOf('\n', opening.start);
  while (line >= 0) {
    const end = fenceCloses(text, line, opening.marker, opening.run);
    if (end) return end;
    line = text.indexOf('\n', line + 1);
  }
  return text.length;
}

function codeSpanEnd(text, index) {
  if (text[index] !== '`') return 0;
  let run = 0;
  while (text[index + run] === '`') run++;
  let cursor = index + run;
  while (cursor < text.length) {
    if (text[cursor] !== '`') {
      cursor++;
      continue;
    }
    let closing = 0;
    while (text[cursor + closing] === '`') closing++;
    if (closing === run) return cursor + closing;
    cursor += closing;
  }
  return 0;
}

function bracketEnd(text, index) {
  if (text[index] !== '[') return 0;
  let depth = 0;
  for (let cursor = index + 1; cursor < text.length; cursor++) {
    const character = text[cursor];
    if (character === '\\') {
      cursor++;
      continue;
    }
    if (character === '[') depth++;
    else if (character === ']') {
      if (depth === 0) return cursor + 1;
      depth--;
    }
  }
  return 0;
}

function parenEnd(text, index) {
  if (text[index] !== '(') return 0;
  let depth = 0;
  for (let cursor = index + 1; cursor < text.length; cursor++) {
    const character = text[cursor];
    if (character === '\\') {
      cursor++;
      continue;
    }
    if (character === '(') depth++;
    else if (character === ')') {
      if (depth === 0) return cursor + 1;
      depth--;
    }
  }
  return 0;
}

function linkEnd(text, index) {
  let start = index;
  if (text[start] === '!') start++;
  const labelEnd = bracketEnd(text, start);
  if (!labelEnd) return 0;
  if (text[labelEnd] === '(') return parenEnd(text, labelEnd);
  if (text[labelEnd] === '[') return bracketEnd(text, labelEnd);
  return 0;
}

function definitionEnd(text, index) {
  if (index > 0 && text[index - 1] !== '\n') return 0;
  let cursor = index;
  let indent = 0;
  while (indent < 4 && text[cursor] === ' ') {
    cursor++;
    indent++;
  }
  if (indent > 3) return 0;
  const labelEnd = bracketEnd(text, cursor);
  if (!labelEnd || text[labelEnd] !== ':') return 0;
  const end = text.indexOf('\n', labelEnd);
  return end < 0 ? text.length : end;
}

function tagEnd(text, index) {
  if (text[index] !== '<') return 0;
  let quote = '';
  for (let cursor = index + 1; cursor < text.length; cursor++) {
    const character = text[cursor];
    if (quote) {
      if (character === quote) quote = '';
      continue;
    }
    if (character === '"' || character === "'") quote = character;
    else if (character === '>') return cursor + 1;
  }
  return 0;
}

const CLOSED_HTML = [
  ['<!--', '-->'],
  ['<![CDATA[', ']]>'],
  ['<?', '?>'],
  ['<!', '>'],
];

function pairedHtmlEnd(text, index) {
  const openingEnd = tagEnd(text, index);
  if (!openingEnd) return 0;
  const opening = text.slice(index, openingEnd);
  const name = /^<([A-Za-z][\w:-]*)\b/.exec(opening)?.[1];
  if (!name) return openingEnd;
  const closing = new RegExp(`</${name}\\s*>`, 'gi');
  closing.lastIndex = openingEnd;
  const match = closing.exec(text);
  return match ? match.index + match[0].length : openingEnd;
}

function htmlEnd(text, index) {
  if (text[index] !== '<') return 0;
  for (const [open, close] of CLOSED_HTML) {
    if (!text.startsWith(open, index)) continue;
    const end = text.indexOf(close, index + open.length);
    return end < 0 ? 0 : end + close.length;
  }
  return pairedHtmlEnd(text, index);
}

function protectedEnd(text, index) {
  return (
    escapedEnd(text, index) ||
    fenceEnd(text, index) ||
    codeSpanEnd(text, index) ||
    definitionEnd(text, index) ||
    linkEnd(text, index) ||
    htmlEnd(text, index)
  );
}

function displayMath(text, index) {
  if (!text.startsWith('$$', index)) return null;
  const closing = text.indexOf('$$', index + 2);
  if (closing < 0) return null;
  const expression = text.slice(index + 2, closing);
  if (!expression.trim() || expression.length > MAX_MATH_LENGTH) return null;
  return { raw: text.slice(index, closing + 2), expression, display: true, end: closing + 2 };
}

function mathOpens(text, index) {
  if (text[index] !== '$' || text.startsWith('$$', index)) return false;
  const first = text[index + 1];
  return Boolean(first) && !/\s/.test(first);
}

function closingDollar(character, previous, next) {
  return character === '$' && previous !== '\\' && !/\s/.test(previous) && !/\d/.test(next);
}

function inlineClosing(text, index) {
  for (let cursor = index + 1; cursor < text.length; cursor++) {
    if (text[cursor] === '\n' && text[cursor + 1] === '\n') return -1;
    if (closingDollar(text[cursor], text[cursor - 1], text[cursor + 1])) return cursor;
  }
  return -1;
}

function inlineMath(text, index) {
  if (!mathOpens(text, index)) return null;
  const closing = inlineClosing(text, index);
  if (closing < 0) return null;
  const expression = text.slice(index + 1, closing);
  if (!expression.trim() || expression.length > MAX_MATH_LENGTH) return null;
  return { raw: text.slice(index, closing + 1), expression, display: false, end: closing + 1 };
}

function mathValue(math) {
  const fallback = escapeHtml(math.raw);
  if (TRUST_REQUIRED.test(math.expression)) return fallback;
  let markup;
  try {
    markup = katex.renderToString(math.expression, {
      ...KATEX_OPTIONS,
      displayMode: math.display,
    });
  } catch {
    return fallback;
  }
  if (markup.includes(`mathcolor="${KATEX_ERROR_COLOR}"`)) return fallback;
  return markup;
}

function tokenizeMath(text) {
  let prefix = '\uE000';
  while (text.includes(prefix)) prefix += '\uE000';
  const values = [];
  let output = '';
  let index = 0;
  while (index < text.length) {
    const skipTo = protectedEnd(text, index);
    if (skipTo) {
      output += text.slice(index, skipTo);
      index = skipTo;
      continue;
    }
    const math =
      values.length < MAX_MATH_EXPRESSIONS
        ? (displayMath(text, index) ?? inlineMath(text, index))
        : null;
    if (!math) {
      output += text[index++];
      continue;
    }
    output += `${prefix}${values.length}\uE001`;
    values.push(mathValue(math));
    index = math.end;
  }
  return { text: output, values, prefix };
}

function fileReferenceAt(text, index) {
  if (text[index] !== '`') return null;
  const end = codeSpanEnd(text, index);
  if (!end) return null;
  let run = 0;
  while (text[index + run] === '`') run++;
  const reference = fileReference(text.slice(index + run, end - run).trim());
  return reference ? { reference, end } : null;
}

function referenceSkipEnd(text, index) {
  return (
    escapedEnd(text, index) ||
    fenceEnd(text, index) ||
    definitionEnd(text, index) ||
    linkEnd(text, index) ||
    htmlEnd(text, index)
  );
}

function tokenizeFileReferences(text) {
  let prefix = '\uE002';
  while (text.includes(prefix)) prefix += '\uE002';
  const values = [];
  let output = '';
  let index = 0;
  while (index < text.length) {
    const skipTo = referenceSkipEnd(text, index);
    if (skipTo) {
      output += text.slice(index, skipTo);
      index = skipTo;
      continue;
    }
    const reference = fileReferenceAt(text, index);
    if (reference) {
      output += `${prefix}${values.length}\uE003`;
      values.push(reference.reference);
      index = reference.end;
      continue;
    }
    output += text[index++];
  }
  return { text: output, values, prefix };
}

export function markdown(text) {
  const cached = MARKDOWN_CACHE.get(text);
  if (cached !== undefined) return cached;
  const tokenized = tokenizeMath(text);
  const references = tokenizeFileReferences(tokenized.text);
  let html = marked.parse(references.text, { gfm: true, breaks: false });
  for (const [serial, value] of references.values.entries())
    html = html.replace(`${references.prefix}${serial}\uE003`, () => fileReferenceValue(value));
  for (const [serial, value] of tokenized.values.entries())
    html = html.replace(`${tokenized.prefix}${serial}\uE001`, () => value);
  const sanitized = DOMPurify.sanitize(html, SANITIZE);
  MARKDOWN_CACHE.set(text, sanitized);
  if (MARKDOWN_CACHE.size > MAX_MARKDOWN_CACHE)
    MARKDOWN_CACHE.delete(MARKDOWN_CACHE.keys().next().value);
  return sanitized;
}
