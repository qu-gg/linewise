import * as monaco from 'monaco-editor/editor/editor.api.js';

export const LINE_HEIGHT = 22;

function syntaxLines(text, count, language) {
  if (!language || typeof monaco.editor.tokenize !== 'function') return [];
  try {
    return monaco.editor.tokenize(text, language).slice(0, count);
  } catch {
    return [];
  }
}

function appendCode(code, text, tokens) {
  if (!tokens?.length) {
    code.textContent = text;
    return;
  }
  for (let index = 0; index < tokens.length; index++) {
    const start = Math.min(text.length, tokens[index].offset ?? 0);
    const end = Math.min(text.length, tokens[index + 1]?.offset ?? text.length);
    if (end <= start) continue;
    const span = document.createElement('span');
    span.className = `mtk${tokens[index].type}`;
    span.textContent = text.slice(start, end);
    code.append(span);
  }
  if (!code.childNodes.length) code.textContent = text;
}

function deletedHeight(entry) {
  const rows = entry.rows.reduce((height, row) => height + row.getBoundingClientRect().height, 0);
  return Math.max(entry.part.count * LINE_HEIGHT, rows || entry.node.scrollHeight || 0);
}

function fit({ editor, zones, drawOverview }, entry) {
  if (!entry.id || !entry.node.isConnected) return;
  const measured = deletedHeight(entry);
  if (!measured || Math.abs(measured - entry.height) <= 1) return;
  entry.height = measured;
  const previous = entry.id;
  editor.changeViewZones((accessor) => {
    accessor.removeZone(previous);
    entry.id = accessor.addZone({
      ...entry.zone,
      heightInLines: undefined,
      heightInPx: measured,
    });
    const index = zones.indexOf(previous);
    if (index >= 0) zones[index] = entry.id;
  });
  drawOverview();
}

function write({ editor, zones, deletedZones, drawOverview }, part, accessor, language) {
  const node = document.createElement('div');
  node.className = 'review-deleted';
  const lines = part.text.replace(/\r\n/g, '\n').split('\n');
  const tokens = syntaxLines(part.text, part.count, language);
  for (const [index, text] of lines.slice(0, part.count).entries()) {
    const row = document.createElement('div');
    const number = document.createElement('span');
    number.className = 'review-old-number';
    number.textContent = String(part.originalLine + index);
    const code = document.createElement('span');
    code.className = 'review-old-code';
    appendCode(code, text, tokens[index]);
    row.append(number, code);
    node.append(row);
  }
  const rows = [...node.children];
  const entry = {
    part,
    node,
    rows,
    observer: undefined,
    id: '',
    top: 0,
    height: part.count * LINE_HEIGHT,
    zone: undefined,
  };
  entry.zone = {
    afterLineNumber: part.line - 1,
    heightInLines: part.count,
    domNode: node,
    suppressMouseDown: false,
    onDomNodeTop: (top) => {
      entry.top = top;
      drawOverview();
    },
  };
  entry.id = accessor.addZone(entry.zone);
  zones.push(entry.id);
  deletedZones.push(entry);
  if (typeof ResizeObserver === 'function') {
    entry.observer = new ResizeObserver(() =>
      fit({ editor, zones, deletedZones, drawOverview }, entry),
    );
    entry.observer.observe(node);
    for (const row of rows) entry.observer.observe(row);
  }
  if (typeof requestAnimationFrame === 'function')
    requestAnimationFrame(() => fit({ editor, zones, deletedZones, drawOverview }, entry));
}

export function createDeletedZones(context) {
  return {
    write: (part, accessor, language) => write(context, part, accessor, language),
    refit: () => {
      for (const entry of context.deletedZones) fit(context, entry);
    },
    disconnect: () => {
      for (const entry of context.deletedZones) entry.observer?.disconnect();
    },
  };
}
