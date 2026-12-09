import * as monaco from 'monaco-editor/editor/editor.api.js';
import 'monaco-editor/basic-languages/monaco.contribution.js';
import { createReviewHeader } from './inline-review-header.js';
import { createDeletedZones, LINE_HEIGHT } from './inline-review-zones.js';
import './inline-review.css';

const host = acquireVsCodeApi();
const root = document.getElementById('editor');
const status = document.getElementById('status');
const toolbar = document.getElementById('toolbar');
let worker;
globalThis.MonacoEnvironment = {
  async getWorker() {
    worker ??= fetch(document.body.dataset.worker).then(async (response) => {
      if (!response.ok) throw new Error('Editor worker unavailable.');
      return URL.createObjectURL(new Blob([await response.text()], { type: 'text/javascript' }));
    });
    return new Worker(await worker);
  },
};

const editor = monaco.editor.create(root, {
  value: '',
  readOnly: true,
  domReadOnly: true,
  automaticLayout: true,
  minimap: { enabled: true },
  scrollBeyondLastLine: false,
  contextmenu: false,
  links: false,
  colorDecorators: false,
  padding: { top: 16, bottom: 24 },
  lineHeight: LINE_HEIGHT,
  wordWrap: 'on',
  wrappingIndent: 'same',
});
const decorations = editor.createDecorationsCollection();
const zones = [];
const deletedZones = [];
const controls = [];
let state;
let applying = false;
let pendingText;
let forceSync = false;
let proposalTimer;
const deletedZoneRenderer = createDeletedZones({ editor, zones, deletedZones });
const reviewHeader = createReviewHeader({
  document,
  editor,
  host,
  getState: () => state,
});

function token(styles, name, fallback) {
  return styles.getPropertyValue(name).trim() || fallback;
}

function theme() {
  const styles = getComputedStyle(document.body);
  monaco.editor.defineTheme('omp-review', {
    base: document.body.classList.contains('vscode-light') ? 'vs' : 'vs-dark',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': token(styles, '--vscode-editor-background', '#1e1e1e'),
      'editor.foreground': token(styles, '--vscode-editor-foreground', '#d4d4d4'),
      'editor.selectionBackground': token(styles, '--vscode-editor-selectionBackground', '#264f78'),
      'editor.inactiveSelectionBackground': token(
        styles,
        '--vscode-editor-inactiveSelectionBackground',
        '#3a3d41',
      ),
      'editor.lineHighlightBackground': token(
        styles,
        '--vscode-editor-lineHighlightBackground',
        '#00000000',
      ),
      'editorGutter.background': token(styles, '--vscode-editorGutter-background', '#1e1e1e'),
      'editorOverviewRuler.border': token(
        styles,
        '--vscode-editorOverviewRuler-border',
        '#00000000',
      ),
    },
  });
  monaco.editor.setTheme('omp-review');
  editor.updateOptions({
    fontFamily: token(styles, '--vscode-editor-font-family', 'monospace'),
    fontSize: Number.parseInt(token(styles, '--vscode-editor-font-size', '13'), 10) || 13,
    wordWrap: 'on',
    wrappingIndent: 'same',
  });
  highlight(state?.parts ?? []);
}

function moveControls() {
  for (const control of controls) {
    control.node.style.top = `${control.top + 2}px`;
    control.node.hidden = control.top < 0 || control.top > root.clientHeight - 36;
  }
}

function glyph(label, icon) {
  const symbol = document.createElement('span');
  symbol.className = `codicon codicon-${icon}`;
  symbol.setAttribute('aria-hidden', 'true');
  return [symbol, document.createTextNode(label)];
}

function button(control, operation, label, icon) {
  const element = document.createElement('button');
  element.type = 'button';
  element.setAttribute('aria-label', `${label} change`);
  element.title = `${label} change`;
  element.append(...glyph(label, icon));
  element.disabled = !state.available;
  element.onclick = () => {
    for (const item of controls)
      for (const child of item.node.querySelectorAll('button')) child.disabled = true;
    host.postMessage({
      type: 'reviewAction',
      changeId: state.changeId,
      revision: state.revision,
      hunkId: control.id,
      operation,
    });
  };
  return element;
}

function floating(hunk) {
  const node = document.createElement('div');
  node.className = 'review-controls';
  node.dataset.hunkId = hunk.id ?? '';
  node.setAttribute('role', 'group');
  node.setAttribute('aria-label', 'Change review');
  const control = { ...hunk, top: -10000, node };
  node.append(
    button(control, 'keep', 'Keep', 'check'),
    button(control, 'discard', 'Undo', 'discard'),
  );
  control.widget = {
    getId: () => `review-${hunk.id ?? 'file'}`,
    getDomNode: () => node,
    getPosition: () => null,
  };
  editor.addOverlayWidget(control.widget);
  controls.push(control);
  controlSpace(control);
}

function controlSpace(control) {
  const last = state.parts
    .filter((part) => part.hunkId === control.id)
    .reduce(
      (line, part) => Math.max(line, part.line + (part.kind === 'added' ? part.count : 0) - 1),
      0,
    );
  const space = document.createElement('div');
  space.setAttribute('aria-hidden', 'true');
  editor.changeViewZones((accessor) => {
    zones.push(
      accessor.addZone({
        afterLineNumber: Math.min(last, editor.getModel().getLineCount()),
        heightInPx: 38,
        domNode: space,
        onDomNodeTop: (top) => {
          control.top = top;
          moveControls();
        },
      }),
    );
  });
}

function actionButton(label, icon, action, description) {
  const element = document.createElement('button');
  element.type = 'button';
  element.dataset.action = action;
  element.title = description;
  element.append(...glyph(label, icon));
  return element;
}

const keepFile = actionButton('Keep file', 'check', 'keepFile', 'Keep the edited proposal');
const undoFile = actionButton('Undo file', 'discard', 'undoFile', 'Undo the whole change');
const resetFile = actionButton(
  'Reset to suggestion',
  'history',
  'resetFile',
  'Restore the agent proposal',
);
if (toolbar) toolbar.append(keepFile, undoFile, resetFile);

function disableActions() {
  for (const element of [keepFile, undoFile, resetFile]) element.disabled = true;
  for (const control of controls)
    for (const child of control.node.querySelectorAll('button')) child.disabled = true;
}

function syncToolbar(editing) {
  toolbar.hidden = !editing;
  const enabled = Boolean(state?.pending && state?.available && state?.editable);
  keepFile.disabled = !enabled;
  undoFile.disabled = !enabled;
  resetFile.disabled = !enabled;
}

function currentText() {
  return editor.getModel().getValue();
}

function cancelProposal() {
  clearTimeout(proposalTimer);
  pendingText = undefined;
}

keepFile.onclick = () => {
  if (!state) return;
  disableActions();
  cancelProposal();
  pendingText = currentText();
  host.postMessage({
    type: 'reviewAction',
    changeId: state.changeId,
    revision: state.revision,
    operation: 'keep',
    text: pendingText,
  });
};
undoFile.onclick = () => {
  if (!state) return;
  disableActions();
  cancelProposal();
  host.postMessage({
    type: 'reviewAction',
    changeId: state.changeId,
    revision: state.revision,
    operation: 'discard',
  });
};
resetFile.onclick = () => {
  if (!state) return;
  disableActions();
  cancelProposal();
  forceSync = true;
  host.postMessage({ type: 'reset', changeId: state.changeId, revision: state.revision });
};

function scheduleProposal() {
  clearTimeout(proposalTimer);
  proposalTimer = setTimeout(() => {
    if (!state || pendingText === undefined) return;
    host.postMessage({
      type: 'proposal',
      changeId: state.changeId,
      revision: state.revision,
      text: pendingText,
    });
  }, 180);
}

function render(next) {
  state = next;
  status.textContent = next.problem ?? '';
  status.hidden = !next.problem;
  const previous = editor.saveViewState();
  editor.changeViewZones((accessor) => {
    for (const zone of zones) accessor.removeZone(zone);
    zones.length = 0;
  });
  for (const control of controls) editor.removeOverlayWidget(control.widget);
  controls.length = 0;
  deletedZoneRenderer.disconnect();
  deletedZones.length = 0;
  const model = editor.getModel();
  const local = model.getValue();
  const syncText =
    local !== next.text && (forceSync || pendingText === undefined || next.text === pendingText);
  if (syncText) {
    applying = true;
    model.setValue(next.text);
    applying = false;
  }
  if (model.getValue() === next.text) pendingText = undefined;
  forceSync = false;
  const editing = Boolean(next.edited || pendingText !== undefined);
  editor.updateOptions({
    readOnly: !(next.pending && next.available && next.editable),
    domReadOnly: !(next.pending && next.available && next.editable),
  });
  syncToolbar(editing);
  reviewHeader.sync(next.line);
  setLanguage(model, next);
  decorate(next.parts);
  if (next.pending && !editing) {
    for (const hunk of reviewControls(next)) floating(hunk);
  }
  if (previous) editor.restoreViewState(previous);
  if (next.line) editor.revealLineInCenter(Math.min(next.line, model.getLineCount()));
  moveControls();
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(deletedZoneRenderer.refit);
}

function setLanguage(model, next) {
  const language =
    next.language ??
    monaco.languages.getLanguages().find((entry) => entry.extensions?.includes(next.extension))
      ?.id ??
    'plaintext';
  monaco.editor.setModelLanguage(model, language);
}

function highlight(parts) {
  const model = editor.getModel();
  const styles = getComputedStyle(document.body);
  const added = token(
    styles,
    '--vscode-minimapGutter-addedBackground',
    token(styles, '--vscode-diffEditor-insertedTextBorder', '#2ea043'),
  );
  const removed = token(
    styles,
    '--vscode-minimapGutter-deletedBackground',
    token(styles, '--vscode-diffEditor-removedTextBorder', '#f85149'),
  );
  const additions = [];
  for (const part of parts) {
    if (part.kind === 'added') {
      additions.push({
        range: new monaco.Range(part.line, 1, part.line + part.count - 1, 1),
        options: {
          isWholeLine: true,
          className: 'review-added',
          linesDecorationsClassName: 'review-add-mark',
          minimap: { color: added, position: monaco.editor.MinimapPosition.Gutter },
          overviewRuler: { color: added, position: monaco.editor.OverviewRulerLane.Left },
        },
      });
      continue;
    }
    const line = Math.min(Math.max(1, part.line), model.getLineCount());
    additions.push({
      range: new monaco.Range(Math.max(1, line - 1), 1, line, 1),
      options: {
        minimap: { color: removed, position: monaco.editor.MinimapPosition.Gutter },
        overviewRuler: { color: removed, position: monaco.editor.OverviewRulerLane.Left },
      },
    });
  }
  decorations.set(additions);
}

function decorate(parts) {
  editor.changeViewZones((accessor) => {
    for (const part of parts) {
      if (part.kind === 'removed') deletedZoneRenderer.write(part, accessor, state?.language);
    }
  });
  highlight(parts);
}

function reviewControls(next) {
  return next.hunks.length ? next.hunks : [{ line: next.parts[0]?.line ?? 1 }];
}

editor.onDidChangeModelContent(() => {
  if (applying || !state?.editable || !state.pending || !state.available) return;
  pendingText = currentText();
  state.edited = true;
  syncToolbar(true);
  for (const control of controls) control.node.hidden = true;
  scheduleProposal();
});
editor.onDidScrollChange(() => {
  moveControls();
});
editor.onDidLayoutChange(() => {
  moveControls();
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(deletedZoneRenderer.refit);
});
editor.onDidChangeCursorPosition(({ position }) => {
  if (!state) return;
  reviewHeader.cursor(position.lineNumber);
  host.postMessage({
    type: 'cursor',
    changeId: state.changeId,
    revision: state.revision,
    line: position.lineNumber,
  });
});
new MutationObserver(theme).observe(document.body, {
  attributes: true,
  attributeFilter: ['class', 'style'],
});
window.addEventListener('message', ({ data }) => {
  if (data?.type === 'inlineReview') render(data);
});
window.addEventListener('unload', () => {
  clearTimeout(proposalTimer);
  editor.getModel()?.dispose();
  editor.dispose();
  worker?.then((url) => URL.revokeObjectURL(url));
});
theme();
host.postMessage({ type: 'ready' });
