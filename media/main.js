import { toolbar } from './toolbar.js';
import { bindPermissions, permissionControl, togglePermissions } from './permissions.js';
import { changesPanel as reviewPanel, reviewRequest, showChanges } from './review.js';
import { canSubmit, composer } from './composer.js';
import { bindComposerEditor } from './composer-editor.js';
import {
  announcements,
  captureFocus,
  captureSelection,
  restoreFocus,
  restoreSelection,
  settleAttentionFocus,
} from './accessibility.js';
import { bindApprovals, refreshApproval } from './approvals.js';
import { bindQuestions } from './questions.js';
import {
  bindSessions,
  isWide,
  managerState,
  sessionManager,
  sessionSidebar,
  showSessions,
} from './sessions.js';
import {
  applyChatFrame,
  canPreserveFooter,
  chatFrame,
  followTranscript,
  removeChatSurface,
  restoreTranscript,
  statusBanner,
  watchLayout,
} from './layout.js';
import { contextPanel as sessionInfo, usagePercentage } from './context-info.js';
import {
  primeTurnCache,
  reconcileTurns,
  mergeTurnPatches,
  transcriptMarkup as renderTranscript,
  transcriptSignature,
  transcriptUi as createTranscriptUi,
} from './transcript.js';
import { pasteImages } from './clipboard.js';
import * as picker from './model-picker.js';
import { bindPromptRecall, recallPrompts } from './prompt-history.js';
const vscode = acquireVsCodeApi();
let diagnostics = false;
const remembered = vscode.getState() ?? {};
const expanded = remembered.expanded ?? {};
let state = { turns: [], changes: [], configs: [] };
let draft = remembered.draft ?? '';
const drafts = remembered.drafts ?? {};
let draftSession = remembered.sessionId;
let editing = remembered.editing ?? null;
let pendingRender = false;
const turnCache = new Map();
let chromeSignature = '';
let chromeWide = false;
let activeThoughts = new Set();
let contextOpen = false;
let notice = '';
const app = document.querySelector('#app');
const announce = announcements(document);
const escape = (text) =>
  String(text ?? '').replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character],
  );
const icon = (name) => `<span class="codicon codicon-${name}" aria-hidden="true"></span>`;
const working = () => state.busy || state.connecting;
const itemButton = (action, name, label, id, disabled = false) =>
  button(action, name, label, `data-id="${escape(id)}" ${disabled ? 'disabled' : ''}`);
function button(action, name, label, extra = '') {
  const blocked =
    (action === 'cancel' && state.cancellable === false) ||
    (['keep', 'discard'].includes(action) && working()) ||
    (action === 'disconnect' && state.busy && state.cancellable === false);
  return `<button type="button" class="icon-button" data-action="${action}" aria-label="${escape(label)}" title="${escape(label)}" ${blocked ? 'disabled' : ''} ${extra}>${icon(name)}</button>`;
}
const send = (type, extra = {}) => vscode.postMessage({ v: 1, type, ...extra });
const sessionTarget = () => (state.sessionId ? { sessionId: state.sessionId } : {});
const composerEditor = bindComposerEditor(app, {
  owner: () => draftSession,
  change: (value, persist = true) => {
    draft = value;
    if (persist) remember();
    const submitButton = app.querySelector('.send');
    if (submitButton) submitButton.disabled = !canSubmit(state, value);
  },
  resetRecall: () => promptRecall.reset(),
});
const promptRecall = bindPromptRecall(app, {
  prompts: () => recallPrompts(state.turns, state.promptHistory),
  getDraft: () => draft,
  edit: (value) => composerEditor.recallApply(value),
  begin: () => composerEditor.recallBegin(),
  end: () => composerEditor.recallEnd(),
});
bindApprovals(send);
bindQuestions(send, render);
bindPermissions(send, render, () => state);
bindSessions(
  send,
  () => {
    remember();
    render();
  },
  () => state,
  remembered.sessions,
);
const transcriptUi = () =>
  createTranscriptUi({ escape, icon, itemButton, expanded, editing, state, working });
const percentage = () => usagePercentage(state.context);
function contextPanel() {
  return sessionInfo(state, contextOpen, { escape, icon, button, working });
}

function changesPanel() {
  return reviewPanel(state, expanded, { escape, icon, button, itemButton });
}

function render() {
  const oldTranscript = document.querySelector('.transcript');
  const follow = followTranscript(oldTranscript);
  const scroll = oldTranscript?.scrollTop ?? 0;
  const dockScroll = document.querySelector('.dock-sections')?.scrollTop ?? 0;
  const focused = captureFocus(app);
  const composerSelection = captureSelection(app.querySelector('#prompt'));
  const hasDraft = (id) => Boolean((draftSession === id ? draft : drafts[id])?.trim());
  const ui = { escape, icon, button, hasDraft };
  const wide = isWide();
  const manager = wide ? '' : sessionManager(state, ui);
  const sidebar = wide ? sessionSidebar(state, ui) : '';
  const header = toolbar(state, button, escape);
  const banner = statusBanner(state.error || notice, icon, escape);
  const transcriptSection = renderTranscript(state, transcriptUi());
  const footer = composer(state, draft, {
    button,
    itemButton,
    escape,
    icon,
    working,
    changesPanel,
    permissions: permissionControl,
    contextPanel,
    contextOpen,
    percentage,
    expanded,
  });
  applyChatFrame(
    app,
    chatFrame({ wide, header, banner, manager, sidebar, transcript: transcriptSection, footer }),
    canPreserveFooter(manager, wide, chromeWide),
  );
  const transcript = document.querySelector('.transcript');
  if (manager) {
    chromeSignature = '';
    removeChatSurface();
    restoreFocus(app, focused);
    announce(state);
    return;
  }
  primeTurnCache(transcript, state, transcriptUi(), turnCache);
  chromeSignature = transcriptSignature(state, wide);
  chromeWide = wide;
  restoreTranscript(transcript, follow, scroll, dockScroll);
  refreshApproval(app);
  picker.refreshModelPicker(app);
  restoreFocus(app, focused);
  restoreSelection(app.querySelector('#prompt'), composerSelection);
  promptRecall.restore();
  composerEditor.sync();
  announce(state);
}

function patchTranscript(transcript) {
  const focused = captureFocus(app);
  const follow = followTranscript(transcript);
  const scroll = transcript.scrollTop;
  reconcileTurns(transcript, state, transcriptUi(), turnCache);
  transcript.scrollTop = follow ? transcript.scrollHeight : scroll;
  restoreFocus(app, focused);
  announce(state);
}

function renderUpdate() {
  const wide = isWide();
  const transcript = document.querySelector('.transcript');
  const canPatch =
    transcript &&
    !managerState().open &&
    wide === chromeWide &&
    chromeSignature === transcriptSignature(state, wide);
  if (canPatch) patchTranscript(transcript);
  else render();
}

watchLayout(render, remember);

function submit() {
  if (!canSubmit(state, draft)) return;
  notice = '';
  send(state.busy ? 'queuePrompt' : 'prompt', { text: draft, ...sessionTarget() });
  promptRecall.reset();
  composerEditor.clear();
  draft = '';
  remember();
  render();
}

function applyEdit() {
  if (!editing?.text.trim() || editing.pending || working() || !state.canHistory) return;
  editing.pending = true;
  send('editPrompt', { id: editing.id, text: editing.text });
  remember();
  render();
}

function remember() {
  vscode.setState({
    draft: promptRecall.draft,
    drafts,
    sessionId: draftSession,
    editing,
    expanded,
    sessions: managerState(),
  });
}
app.addEventListener('submit', (event) => {
  event.preventDefault();
  submit();
});
app.addEventListener('input', (event) => {
  if (event.target.id === 'history-prompt' && editing) {
    editing.text = event.target.value;
    remember();
    document.querySelector('[data-action="applyEdit"]').disabled =
      !editing.text.trim() || editing.pending || working() || !state.canHistory;
    return;
  }
  if (event.target.id !== 'prompt') return;
  promptRecall.reset();
  draft = event.target.value;
  remember();
  const submitButton = document.querySelector('.send');
  if (submitButton) submitButton.disabled = !canSubmit(state, draft);
});
function isDictationShortcut(event) {
  return (
    event.target.id === 'prompt' &&
    (event.code === 'Space' || event.key === ' ') &&
    event.shiftKey &&
    (event.ctrlKey || event.metaKey) &&
    !event.altKey &&
    !event.isComposing
  );
}
app.addEventListener('keydown', (event) => {
  if (isDictationShortcut(event)) {
    event.preventDefault();
    send('dictationToggle');
    return;
  }
  if (
    event.target.id === 'history-prompt' &&
    event.key === 'Enter' &&
    !event.shiftKey &&
    !event.isComposing
  ) {
    event.preventDefault();
    applyEdit();
  }
  if (
    event.target.id === 'prompt' &&
    event.key === 'Enter' &&
    !event.shiftKey &&
    !event.isComposing
  ) {
    event.preventDefault();
    submit();
  }
});
app.addEventListener('change', (event) => {
  if (event.target.dataset.route) send('modelRoute', { value: event.target.value });
  else if (event.target.dataset.config)
    send('config', { id: event.target.dataset.config, value: event.target.value });
});
app.addEventListener(
  'paste',
  (event) =>
    void pasteImages(event, {
      working,
      setNotice: (value) => {
        notice = value;
      },
      send: (images) => send('pasteImages', { images }),
      edit: (value, position) => composerEditor.edit(value, position),
      render,
      focus: () => document.querySelector('#prompt')?.focus({ preventScroll: true }),
    }),
);
function rememberDisclosure(summary, target) {
  if (summary?.parentElement.dataset.disclosure && !target) {
    const details = summary.parentElement;
    setTimeout(() => {
      expanded[details.dataset.disclosure] = details.open;
      remember();
    }, 0);
  }
}

function beginEdit(id) {
  const current = state.turns.find((candidate) => candidate.id === id);
  if (!current || working()) return;
  editing = { id: current.id, text: current.prompt, pending: false };
  remember();
  render();
  document.querySelector('#history-prompt')?.focus({ preventScroll: true });
}

function cancelEdit() {
  editing = null;
  remember();
  render();
  document.querySelector('#prompt')?.focus({ preventScroll: true });
}

function contextAction(action) {
  contextOpen = action === 'context' && !contextOpen;
  render();
  document
    .querySelector(contextOpen ? '.context-popover' : '#context-toggle')
    .focus({ preventScroll: true });
}

function offerAction(action, id) {
  send(action, { id });
  document.querySelector('#prompt')?.focus({ preventScroll: true });
}

function escapeOffer(event) {
  if (event.key !== 'Escape' || !event.target.closest?.('.context-offer') || working()) return;
  event.preventDefault();
  offerAction('dismissOffer', state.contextOffer.id);
}

const sessionActions = new Set(['cancel', 'removeQueued', 'clearQueue', 'resumeQueue']);
function buttonAction(target) {
  const actions = {
    edit: () => beginEdit(target.dataset.id),
    cancelEdit,
    applyEdit,
    pickModel: () =>
      picker.modelPickerOpen()
        ? picker.closeModelPicker(render)
        : picker.openModelPicker(send, render),
    permissions: () => togglePermissions(render, () => state),
    loadOlder: () => send('loadOlder'),
    forkBefore: () => send('forkTurn', { id: target.dataset.id, boundary: 'before' }),
    forkAfter: () => send('forkTurn', { id: target.dataset.id, boundary: 'after' }),
    retryTurn: () => send('retryTurn', { id: target.dataset.id }),
    copyAnswer: () => send('copyTool', { id: target.dataset.id }),
    showChanges,
    context: () => contextAction('context'),
    closeContext: () => contextAction('closeContext'),
    attachOffer: () => offerAction('attachOffer', target.dataset.id),
    dismissOffer: () => offerAction('dismissOffer', target.dataset.id),
    dictation: () => send('dictationToggle'),
  };
  const handler = actions[target.dataset.action];
  if (handler) handler();
  else
    send(target.dataset.action, {
      ...reviewRequest(target),
      ...(sessionActions.has(target.dataset.action) ? sessionTarget() : {}),
    });
}

app.addEventListener('click', (event) => {
  const target = event.target.closest('[data-action]');
  const summary = event.target.closest('summary');
  rememberDisclosure(summary, target);
  const link = event.target.closest('a');
  if (link) {
    event.preventDefault();
    send('link', { href: link.getAttribute('href') });
    return;
  }
  if (target) {
    if (target.disabled) return;
    if (summary) event.preventDefault();
    buttonAction(target);
  }
});
document.addEventListener('click', (event) => {
  if (contextOpen && !event.target.closest('.context-popover, .context-toggle')) {
    contextOpen = false;
    render();
  }
});
document.addEventListener('keydown', (event) => {
  escapeOffer(event);
  if (event.key === 'Escape' && editing && !editing.pending) {
    event.preventDefault();
    editing = null;
    remember();
    render();
    document.querySelector('#prompt')?.focus({ preventScroll: true });
  }
  if (event.key === 'Escape' && contextOpen) {
    event.preventDefault();
    contextOpen = false;
    render();
    document.querySelector('#context-toggle').focus({ preventScroll: true });
  }
});
function editResult(data) {
  if (editing?.id === data.id) {
    if (data.ok) editing = null;
    else {
      editing.pending = false;
      editing.id = data.turnId ?? editing.id;
    }
    remember();
    render();
  }
}

function switchDraft(incoming) {
  const owner = incoming.sessionId ?? 'new';
  if (owner === draftSession) return;
  const outgoing = promptRecall.draft;
  if (draftSession) drafts[draftSession] = outgoing;
  promptRecall.reset();
  const initialDraft = !draftSession || draftSession === 'new';
  draft = drafts[owner] ?? (initialDraft ? outgoing : '');
  if (draftSession === 'new') delete drafts.new;
  if (draftSession) editing = null;
  draftSession = owner;
}

function settleThoughts(turns) {
  const thinking = new Set(
    turns
      .filter(
        (current) => current.status === 'running' && current.blocks.at(-1)?.kind === 'thought',
      )
      .map((current) => current.blocks.at(-1).id),
  );
  for (const id of activeThoughts) if (!thinking.has(id)) expanded[id] = false;
  activeThoughts = thinking;
}

function pruneDrafts(ids) {
  if (!Array.isArray(ids)) return;
  const retained = new Set(ids);
  for (const id of Object.keys(drafts)) {
    if (retained.has(id)) continue;
    delete drafts[id];
    composerEditor.forget(id);
  }
  if (draftSession && !retained.has(draftSession)) {
    promptRecall.reset();
    composerEditor.clear();
    draft = '';
    editing = null;
    draftSession = undefined;
  }
}

function scheduleRender() {
  if (pendingRender) return;
  pendingRender = true;
  requestAnimationFrame(() => {
    pendingRender = false;
    const started = performance.now();
    renderUpdate();
    if (diagnostics) send('perfFrame', { frameMs: performance.now() - started });
  });
}

function receiveState(incoming) {
  pruneDrafts(incoming.sessionIds);
  switchDraft(incoming);
  settleThoughts(incoming.turns);
  remember();
  diagnostics = incoming.diagnostics === true;
  state = incoming.changes === undefined ? { ...incoming, changes: state.changes } : incoming;
  scheduleRender();
}

function receivePatch(patch) {
  if (patch.chrome) state = { ...state, ...patch.chrome };
  if (patch.hiddenTurns !== undefined) state.hiddenTurns = patch.hiddenTurns;
  if (patch.turns?.length) {
    state.turns = mergeTurnPatches(state.turns, patch.turns);
    settleThoughts(state.turns);
  }
  scheduleRender();
}

function focusTerminals(sessionId) {
  if (state.connected && state.busy && state.sessionId === sessionId)
    document
      .querySelector('[data-action="terminals"]:not(:disabled)')
      ?.focus({ preventScroll: true });
}

function focusAttention(event, nextFrame = true) {
  if (state.sessionId !== event.sessionId) return;
  const pending = event.kind === 'approval' ? state.approval : state.question;
  if (event.kind !== 'finished' && pending?.id !== event.id) return;
  if (managerState().open) {
    showSessions(false);
    render();
    remember();
  }
  const selector = {
    approval: '.approval-card',
    questions: '.question-card[data-question-id]',
    finished: '#prompt',
  }[event.kind];
  const target = document.querySelector(selector);
  if (!target) return;
  target.focus({ preventScroll: true });
  if (nextFrame) settleAttentionFocus(app, () => focusAttention(event, false));
}

window.addEventListener('focus', () => send('focus', { focused: true }));
window.addEventListener('blur', () => send('focus', { focused: false }));

function selectionBounds(field, current) {
  const rawStart = Number.isInteger(field?.selectionStart) ? field.selectionStart : current.length;
  const rawEnd = Number.isInteger(field?.selectionEnd) ? field.selectionEnd : rawStart;
  const start = Math.max(0, Math.min(rawStart, current.length));
  return {
    start,
    end: Math.max(start, Math.min(rawEnd, current.length)),
  };
}

function insertionSpacing(before, after, clipped) {
  const lead = before && !/\s$/.test(before) && !/^[.,!?;:]/.test(clipped) ? ' ' : '';
  const trail = after && !/^\s/.test(after) && !/[.,!?;:]$/.test(clipped) ? ' ' : '';
  return { lead, trail };
}

function insertDictation(text, sessionId) {
  const clipped = String(text ?? '').trim();
  if (!clipped) return;
  if ((sessionId ?? 'new') !== (state.sessionId ?? 'new')) return;
  const field = document.querySelector('#prompt');
  const current = draft;
  const { start, end } = selectionBounds(field, current);
  const before = current.slice(0, start);
  const after = current.slice(end);
  const { lead, trail } = insertionSpacing(before, after, clipped);
  const inserted = `${lead}${clipped}${trail}`;
  composerEditor.edit(`${before}${inserted}${after}`, before.length + inserted.length);
  if (!document.hasFocus()) return;
  const caret = before.length + inserted.length;
  const updated = document.querySelector('#prompt');
  updated?.focus({ preventScroll: true });
  updated?.setSelectionRange(caret, caret);
}
const messageActions = {
  editResult,
  dictation: (data) => insertDictation(data.text, data.sessionId),
  draft: (data) => {
    promptRecall.reset();
    composerEditor.clear();
    draft = data.text;
    remember();
    render();
    document.querySelector('#prompt')?.focus({ preventScroll: true });
  },
  state: (data) => receiveState(data.state),
  statePatch: (data) => receivePatch(data.state),
  focusTerminals: (data) => focusTerminals(data.sessionId),
  focusAttention,
  showSessions: () => {
    showSessions();
    render();
    remember();
    document.querySelector('#session-search')?.focus();
  },
};
window.addEventListener('message', (event) => {
  if (event.data?.v !== 1) return;
  if (Object.hasOwn(messageActions, event.data.type)) messageActions[event.data.type](event.data);
});
picker.bindModelPicker(send, render);
render();
send('ready');
send('focus', { focused: document.hasFocus() });
