import { taskPanel } from './tasks.js';
import { approvalCard } from './approvals.js';
import {
  modelPicker,
  modelPickerPopover,
  modelRoutePicker,
  modelRouteNotice,
} from './model-picker.js';
import { memoryDetail, memoryStatus } from './memory.js';

export function canSubmit(state, draft) {
  return Boolean(
    draft.trim() &&
    !state.connecting &&
    (!state.busy || (state.cancellable && (state.queued?.length ?? 0) < 5)),
  );
}

function configs(state, { escape, working }) {
  return state.configs
    .filter((config) => config.id !== 'model')
    .map(
      (config) =>
        `<select id="config-${escape(config.id)}" aria-label="${escape(config.name)}" title="${escape(config.name)}" data-config="${escape(config.id)}" ${working() ? 'disabled' : ''}>${config.options.map((option) => `<option value="${escape(option.value)}" ${option.value === config.value ? 'selected' : ''}>${escape(option.name)}</option>`).join('')}</select>`,
    )
    .join('');
}

function contextLimit(state, { escape, working }) {
  const limit = state.contextLimit;
  if (!limit?.available || !limit.options?.length) return '';
  return `<select id="context-limit" class="context-limit" data-context-limit="1" aria-label="Context limit" title="OMP auto-compaction threshold for this session; OMP still caps at the model window" ${working() ? 'disabled' : ''}>${limit.options.map((option) => `<option value="${escape(option.value)}" ${option.disabled ? 'disabled' : ''} ${option.selected ? 'selected' : ''}>${escape(option.label)}</option>`).join('')}</select>`;
}

function attachments(state, { button, itemButton, escape, icon, working }) {
  const snapshots = state.attachments ?? [];
  const icons = { diagnostics: 'warning', image: 'file-media', browser: 'globe' };
  const add = button('attachContext', 'add', 'Add Context', working() ? 'disabled' : '');
  const offer = activeEditorOffer(state, { itemButton, escape, icon, working });
  if (!snapshots.length)
    return `<div class="prompt-context">${add}<span class="workspace-tag" title="${escape(state.attachment ?? state.workspace)}">${icon(state.attachment ? 'file-code' : 'folder')}${escape(state.attachment ?? state.workspace ?? '')}</span>${offer}</div>`;
  return `<div class="prompt-context">${add}<ul class="attachments" aria-label="Attached Context">${snapshots.map((snapshot) => `<li><button type="button" class="attachment-inspect" data-action="inspectAttachment" data-id="${escape(snapshot.id)}" title="${escape(snapshot.uri)}">${icon(icons[snapshot.kind] ?? 'file-code')}<span>${escape(snapshot.label)}</span></button>${itemButton('removeAttachment', 'close', `Remove ${snapshot.label}`, snapshot.id, working())}</li>`).join('')}</ul>${offer}</div>`;
}

function activeEditorOffer(state, { itemButton, escape, icon, working }) {
  const offer = state.contextOffer;
  if (!offer) return '';
  const label = escape(offer.label);
  return `<span class="context-offer"><button type="button" data-action="attachOffer" data-id="${escape(offer.id)}" aria-label="Add ${label} as Context" title="Add ${label} as Context" ${working() ? 'disabled' : ''}>${icon('file-code')}<span>${label}</span>${icon('add')}</button>${itemButton('dismissOffer', 'close', 'Dismiss Active File', offer.id, working())}</span>`;
}

const DICTATION_BUSY = {
  downloading: 'Downloading Dictation Model',
  starting: 'Starting Dictation',
  transcribing: 'Transcribing Dictation',
};

function speechState(state) {
  return state.speech ?? { state: 'idle', text: '' };
}

function dictationButton(state, { escape, icon }) {
  const current = speechState(state).state;
  const active = current === 'recording';
  const busyLabel = DICTATION_BUSY[current];
  if (busyLabel)
    return `<button type="button" class="icon-button dictation busy" data-action="dictation" aria-label="${escape(busyLabel)}" title="${escape(busyLabel)}" disabled>${icon('loading codicon-modifier-spin')}</button>`;
  const label = active ? 'Stop Dictation' : 'Start Dictation';
  const title = active
    ? 'Stop local dictation (Ctrl+Shift+Space)'
    : 'Start local dictation (Ctrl+Shift+Space)';
  return `<button type="button" class="icon-button dictation ${active ? 'recording' : ''}" data-action="dictation" aria-label="${escape(label)}" title="${escape(title)}" aria-pressed="${active}">${icon(active ? 'debug-stop' : 'mic')}</button>`;
}

function dictationLive(state, { escape, icon }) {
  const speech = speechState(state);
  switch (speech.state) {
    case 'recording':
      return `<div class="dictation-live" aria-label="Live dictation"><span class="dictation-dot" aria-hidden="true"></span>${icon('mic')}<span>${escape(speech.text || 'Listening…')}</span></div>`;
    case 'starting':
      return `<div class="dictation-live" aria-label="Dictation status">${icon('loading codicon-modifier-spin')}<span>Starting local dictation…</span></div>`;
    case 'transcribing':
      return `<div class="dictation-live" aria-label="Dictation status">${icon('loading codicon-modifier-spin')}<span>Transcribing…</span></div>`;
    case 'downloading':
      return `<div class="dictation-live" aria-label="Dictation status">${icon('cloud-download')}<span>Downloading local dictation model…</span></div>`;
    default:
      return '';
  }
}
function sendButton(state, draft, { button, icon }) {
  const label = state.busy ? 'Queue Follow-up' : 'Send';
  const send = `<button class="icon-button send" type="submit" aria-label="${label}" title="${label}" ${canSubmit(state, draft) ? '' : 'disabled'}>${icon(state.busy ? 'add' : 'arrow-up')}</button>`;
  if (state.busy)
    return `${state.cancellable ? send : ''}${button('cancel', 'debug-stop', 'Stop')}`;
  return send;
}

function followUps(state, expanded, { button, itemButton, escape, icon }) {
  if (!state.queued?.length) return '';
  const key = `queue-${state.sessionId}`;
  return `<details class="follow-ups dock-section" aria-label="Queued Prompts" data-disclosure="${escape(key)}" ${expanded[key] !== false ? 'open' : ''}><summary><span>Queued Prompts (${state.queued.length})</span>${state.queuePaused ? '<span>Paused</span>' : ''}<span class="dock-actions">${state.queuePaused ? button('resumeQueue', 'play', 'Resume Follow-ups', state.busy || state.connecting ? 'disabled' : '') : ''}${button('clearQueue', 'clear-all', 'Clear Follow-ups')}</span></summary><ol>${state.queued.map((item) => `<li>${icon('comment')}<span class="queued-prompt" title="${escape(item.text)}">${escape(item.text)}</span>${itemButton('removeQueued', 'close', 'Remove Follow-up', item.id)}</li>`).join('')}</ol></details>`;
}

function sessionStatus(state, { escape, icon }) {
  const label = state.connecting ? 'Connecting' : state.connected ? state.host : 'Disconnected';
  const memory =
    state.connected && state.memory
      ? `<button type="button" class="memory-status" data-action="memories" title="${escape(memoryDetail(state.memory))}" aria-label="${escape(memoryDetail(state.memory))}">${icon('database')}${escape(memoryStatus(state.memory))}</button>`
      : '';
  return `<span class="host-status">${icon('vm')}${escape(label)}</span>${memory}`;
}

function contextToggle({ percentage, icon }, contextOpen) {
  const percent = percentage();
  return `<button type="button" id="context-toggle" class="context-toggle icon-button" data-action="context" aria-label="Session Context" aria-expanded="${contextOpen}" title="${percent === undefined ? 'Session context' : `${percent}% context used`}">${icon('pie-chart')}${percent === undefined ? '' : `<span>${percent}%</span>`}</button>`;
}

export function composer(state, draft, ui) {
  const {
    button,
    escape,
    icon,
    working,
    changesPanel,
    permissions,
    contextPanel,
    contextOpen,
    expanded,
  } = ui;
  return `<footer data-session-owner="${escape(state.sessionId ?? '')}"><div class="chat-dock"><div class="dock-sections">${followUps(state, expanded, ui)}${taskPanel(state, expanded, ui)}${changesPanel()}</div>${approvalCard(state, ui, 'file')}<form id="composer">${attachments(state, ui)}${dictationLive(state, ui)}<textarea id="prompt" rows="2" aria-label="Message OMP" placeholder="Describe what to build" title="Paste text or images from the clipboard">${escape(draft)}</textarea><div class="composer-tools">${modelPicker(state, ui)}${modelRoutePicker(state, ui)}<div class="config-controls">${configs(state, ui)}${contextLimit(state, ui)}</div>${dictationButton(state, ui)}${sendButton(state, draft, ui)}</div></form></div><div class="statusbar">${sessionStatus(state, ui)}${permissions(state, working(), icon)}${modelRouteNotice(state, ui)}<span class="status-spacer"></span>${button('compact', 'collapse-all', 'Compact Context Now', !state.connected || !state.canCompact || working() ? 'disabled' : '')}${contextToggle(ui, contextOpen)}${contextPanel()}</div>${modelPickerPopover(state, ui)}</footer>`;
}
