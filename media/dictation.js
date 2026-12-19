export function isDictationShortcut(event) {
  return (
    (event.code === 'Space' || event.key === ' ') &&
    event.shiftKey &&
    (event.ctrlKey || event.metaKey) &&
    !event.altKey &&
    !event.isComposing
  );
}

function selectionBounds(field, length) {
  const rawStart = Number.isInteger(field.selectionStart) ? field.selectionStart : length;
  const rawEnd = Number.isInteger(field.selectionEnd) ? field.selectionEnd : rawStart;
  const start = Math.max(0, Math.min(rawStart, length));
  return { start, end: Math.max(start, Math.min(rawEnd, length)) };
}

function insertionSpacing(before, after, clipped) {
  const lead = before && !/\s$/.test(before) && !/^[.,!?;:]/.test(clipped) ? ' ' : '';
  const trail = after && !/^\s/.test(after) && !/[.,!?;:]$/.test(clipped) ? ' ' : '';
  return { lead, trail };
}

export function dictationEdit(field, current, text) {
  const clipped = String(text ?? '').trim();
  if (!clipped) return undefined;
  const { start, end } = selectionBounds(field, current.length);
  const before = current.slice(0, start);
  const after = current.slice(end);
  const { lead, trail } = insertionSpacing(before, after, clipped);
  const inserted = `${lead}${clipped}${trail}`;
  return { value: `${before}${inserted}${after}`, caret: before.length + inserted.length };
}
