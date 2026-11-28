const HISTORY_LIMIT = 100;

function snapshot(field) {
  const value = field.value;
  const start = Number.isInteger(field.selectionStart) ? field.selectionStart : value.length;
  const end = Number.isInteger(field.selectionEnd) ? field.selectionEnd : start;
  return { value, start, end };
}

function apply(field, state) {
  if (field.value !== state.value) field.value = state.value;
  const length = state.value.length;
  const start = Math.min(Math.max(state.start, 0), length);
  const end = Math.min(Math.max(state.end, start), length);
  field.setSelectionRange(start, end);
}

function promptField(app) {
  return app.querySelector('#prompt');
}

function isPrompt(target) {
  return target?.id === 'prompt';
}

function ownerKey(state) {
  return state.owner() ?? 'new';
}

function history(state, name = ownerKey(state)) {
  let entry = state.histories.get(name);
  if (!entry) {
    entry = { undo: [], redo: [] };
    state.histories.set(name, entry);
  }
  return entry;
}

function push(state, saved, name = ownerKey(state)) {
  if (!saved) return;
  const entry = history(state, name);
  entry.undo.push(saved);
  if (entry.undo.length > HISTORY_LIMIT) entry.undo.shift();
  entry.redo.length = 0;
}

function historyKey(event) {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return null;
  const key = event.key.toLowerCase();
  if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
  if (key === 'y' && event.ctrlKey && !event.metaKey) return 'redo';
  return null;
}

function undo(state, field) {
  const entry = history(state);
  const previous = entry.undo.pop();
  if (!previous) return;
  entry.redo.push(snapshot(field));
  if (entry.redo.length > HISTORY_LIMIT) entry.redo.shift();
  apply(field, previous);
  state.last = snapshot(field);
  state.change(previous.value);
}

function redo(state, field) {
  const entry = history(state);
  const next = entry.redo.pop();
  if (!next) return;
  entry.undo.push(snapshot(field));
  if (entry.undo.length > HISTORY_LIMIT) entry.undo.shift();
  apply(field, next);
  state.last = snapshot(field);
  state.change(next.value);
}

function edit(state, value, position = value.length) {
  const field = promptField(state.app);
  if (!field) return;
  const before = snapshot(field);
  if (before.value !== value) push(state, before);
  apply(field, { value, start: position, end: position });
  state.last = snapshot(field);
  state.change(value);
}

function sync(state) {
  const field = promptField(state.app);
  if (field) state.last = snapshot(field);
}

function clear(state) {
  state.histories.delete(ownerKey(state));
  state.pending = null;
  const field = promptField(state.app);
  state.last = field ? snapshot(field) : null;
}

function recallBegin(state) {
  if (state.recall) recallEnd(state);
  const field = promptField(state.app);
  state.recall = field ? { owner: ownerKey(state), start: snapshot(field) } : null;
}

function recallApply(state, value) {
  const field = promptField(state.app);
  if (!field) return;
  apply(field, { value, start: 0, end: 0 });
  state.last = snapshot(field);
  state.change(value, false);
}

function recallEnd(state) {
  if (!state.recall) return;
  const opened = state.recall;
  state.recall = null;
  const field = promptField(state.app);
  if (field && opened.start.value !== field.value) push(state, opened.start, opened.owner);
}

function onKeydown(state, event) {
  if (!isPrompt(event.target) || event.isComposing || event.keyCode === 229) return;
  const action = historyKey(event);
  if (!action) return;
  event.preventDefault();
  state.resetRecall?.();
  if (action === 'undo') undo(state, event.target);
  else redo(state, event.target);
}

function onBeforeInput(state, event) {
  if (!isPrompt(event.target)) return;
  if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') {
    event.preventDefault();
    state.resetRecall?.();
    if (event.inputType === 'historyUndo') undo(state, event.target);
    else redo(state, event.target);
    return;
  }
  if (state.composing || event.isComposing) return;
  state.pending = snapshot(event.target);
}

function onInput(state, event) {
  if (!isPrompt(event.target)) return;
  const after = snapshot(event.target);
  if (state.composing || event.isComposing) {
    state.last = after;
    return;
  }
  const before = state.pending ?? state.last;
  state.pending = null;
  if (before && before.value !== after.value) push(state, before);
  state.last = after;
}

function onCompositionStart(state, event) {
  if (!isPrompt(event.target)) return;
  state.composing = true;
  if (!state.pending) state.pending = snapshot(event.target);
}

function onCompositionEnd(state, event) {
  if (isPrompt(event.target)) state.composing = false;
}

export function bindComposerEditor(app, options) {
  const state = {
    app,
    ...options,
    histories: new Map(),
    last: null,
    pending: null,
    composing: false,
    recall: null,
  };
  app.addEventListener('keydown', (event) => onKeydown(state, event));
  app.addEventListener('beforeinput', (event) => onBeforeInput(state, event));
  app.addEventListener('input', (event) => onInput(state, event));
  app.addEventListener('compositionstart', (event) => onCompositionStart(state, event));
  app.addEventListener('compositionend', (event) => onCompositionEnd(state, event));
  return {
    edit: (value, position) => edit(state, value, position),
    sync: () => sync(state),
    clear: () => clear(state),
    forget: (name) => state.histories.delete(name),
    recallBegin: () => recallBegin(state),
    recallApply: (value) => recallApply(state, value),
    recallEnd: () => recallEnd(state),
  };
}
