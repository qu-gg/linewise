import test from 'node:test';
import assert from 'node:assert/strict';
import { dom, element, input, message, messages, remembered, update } from './webview-setup.js';

const undo = () =>
  element('#prompt').dispatchEvent(
    new dom.window.KeyboardEvent('keydown', {
      key: 'z',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );

test('composer microphone button toggles dictation and shows escaped live text', () => {
  update({ speech: { state: 'idle', text: '' } });
  const start = element<HTMLButtonElement>('[data-action="dictation"]');
  assert.equal(dom.window.document.querySelector('.dictation-live'), null);
  assert.equal(start.getAttribute('aria-label'), 'Start Dictation');
  assert.equal(start.getAttribute('aria-pressed'), 'false');
  start.click();
  assert.deepEqual(messages.at(-1), { v: 1, type: 'dictationToggle' });
  assert.equal(dom.window.document.querySelector('.dictation-live'), null);

  update({ speech: { state: 'recording', text: '<b>partial</b>' } });
  const stop = element<HTMLButtonElement>('[data-action="dictation"]');
  assert.equal(stop.getAttribute('aria-label'), 'Stop Dictation');
  assert.equal(stop.getAttribute('aria-pressed'), 'true');
  assert.match(stop.className, /recording/);
  const live = element('.dictation-live');
  assert.match(live.textContent!, /<b>partial<\/b>/);
  assert.equal(live.querySelector('b'), null);
  stop.click();
  assert.deepEqual(messages.at(-1), { v: 1, type: 'dictationToggle' });

  update({ speech: { state: 'downloading', text: '' } });
  const downloading = element<HTMLButtonElement>('[data-action="dictation"]');
  assert.equal(downloading.disabled, true);
  assert.match(element('.dictation-live').textContent!, /Downloading local dictation model/);
  downloading.click();
  assert.equal(messages.filter((entry) => entry.type === 'dictationToggle').length, 2);
  for (const [state, label, text] of [
    ['starting', 'Starting Dictation', 'Starting local dictation'],
    ['transcribing', 'Transcribing Dictation', 'Transcribing'],
  ] as const) {
    update({ speech: { state, text: '' } });
    const busy = element<HTMLButtonElement>('[data-action="dictation"]');
    assert.equal(busy.disabled, true);
    assert.equal(busy.getAttribute('aria-label'), label);
    assert.ok(element('.dictation-live').textContent!.includes(text));
  }
});

test('composer keyboard shortcut starts and stops dictation from any chat focus without sending a prompt', () => {
  update({ speech: { state: 'idle', text: '' } });
  const event = new dom.window.KeyboardEvent('keydown', {
    key: ' ',
    code: 'Space',
    ctrlKey: true,
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  });
  element('#composer').dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(messages.at(-1), { v: 1, type: 'dictationToggle' });
  assert.equal(
    messages.some((entry) => entry.type === 'prompt'),
    false,
  );
});

test('final dictation inserts at the caret with spacing and remains one undo step', () => {
  update({ sessionId: 'dictation-session', speech: { state: 'idle', text: '' } });
  input('#prompt', 'hello');
  const field = element<HTMLTextAreaElement>('#prompt');
  field.setSelectionRange(5, 5);
  message({
    v: 1,
    type: 'dictation',
    text: 'world',
    sessionId: 'dictation-session',
  });
  assert.equal(field.value, 'hello world');
  assert.equal(field.selectionStart, 11);
  assert.equal(remembered.draft, 'hello world');
  assert.equal(
    messages.some((entry) => entry.type === 'prompt' || entry.type === 'queuePrompt'),
    false,
  );
  assert.equal(undo(), false);
  assert.equal(field.value, 'hello');
  assert.equal(remembered.draft, 'hello');
});

test('dictation auto-send submits the completed prompt when enabled', () => {
  update({ sessionId: 'auto-send', speech: { state: 'idle', text: '', autoSend: true } });
  input('#prompt', 'hello');
  const field = element<HTMLTextAreaElement>('#prompt');
  field.setSelectionRange(5, 5);
  message({ v: 1, type: 'dictation', text: 'world', sessionId: 'auto-send' });
  assert.deepEqual(messages.at(-1), {
    v: 1,
    type: 'prompt',
    text: 'hello world',
    sessionId: 'auto-send',
  });
  assert.equal(element<HTMLTextAreaElement>('#prompt').value, '');
  assert.equal(remembered.draft, '');
});

test('dictation auto-send leaves the draft when the composer cannot send', () => {
  update({
    sessionId: 'auto-wait',
    connecting: true,
    speech: { state: 'idle', text: '', autoSend: true },
  });
  input('#prompt', 'hello');
  message({ v: 1, type: 'dictation', text: 'world', sessionId: 'auto-wait' });
  assert.equal(element<HTMLTextAreaElement>('#prompt').value, 'hello world');
  assert.equal(remembered.draft, 'hello world');
  assert.equal(
    messages.some((entry) => entry.type === 'prompt' || entry.type === 'queuePrompt'),
    false,
  );
});

test('dictation replaces selection, inserts mid-text spacing, and ignores another session', () => {
  update({ sessionId: 'active-session', speech: { state: 'idle', text: '' } });
  input('#prompt', 'hello world');
  const field = element<HTMLTextAreaElement>('#prompt');
  field.setSelectionRange(5, 5);
  message({ v: 1, type: 'dictation', text: 'there', sessionId: 'active-session' });
  assert.equal(field.value, 'hello there world');

  field.setSelectionRange(0, 5);
  message({ v: 1, type: 'dictation', text: 'Hi', sessionId: 'active-session' });
  assert.equal(field.value, 'Hi there world');

  message({ v: 1, type: 'dictation', text: 'ignored', sessionId: 'other-session' });
  assert.equal(field.value, 'Hi there world');
  message({ v: 1, type: 'dictation', text: '   ', sessionId: 'active-session' });
  assert.equal(field.value, 'Hi there world');
  const end = String(field.value).length;
  field.setSelectionRange(end, end);
  message({ v: 1, type: 'dictation', text: '.', sessionId: 'active-session' });
  assert.equal(field.value, 'Hi there world.');
  assert.equal(field.selectionStart, end + 1);
  assert.equal(
    messages.some((entry) => entry.type === 'prompt'),
    false,
  );
});
