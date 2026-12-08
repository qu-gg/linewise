import test from 'node:test';
import assert from 'node:assert/strict';
import { dom, element, input, messages, remembered, turn, update } from './webview-setup.js';

const key = (value: string, init: KeyboardEventInit = {}) =>
  element('#prompt').dispatchEvent(
    new dom.window.KeyboardEvent('keydown', {
      key: value,
      bubbles: true,
      cancelable: true,
      ...init,
    }),
  );

const beforeInput = (inputType = 'insertText', init: InputEventInit = {}) => {
  const event = new dom.window.InputEvent('beforeinput', {
    inputType,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  element('#prompt').dispatchEvent(event);
  return event;
};

const edit = (value: string, start = value.length, end = start) => {
  beforeInput();
  const field = element<HTMLTextAreaElement>('#prompt');
  field.value = value;
  field.setSelectionRange(start, end);
  field.dispatchEvent(
    new dom.window.InputEvent('input', { inputType: 'insertText', bubbles: true }),
  );
  return field;
};

const rerender = (prompt: string) => update({ turns: [{ ...turn(), prompt }] });

test('composer undo and redo survive a full webview rerender without sending', () => {
  update({ turns: [turn()] });
  input('#prompt', 'first');
  edit('first edit', 10);
  const field = element<HTMLTextAreaElement>('#prompt');
  field.focus();
  field.setSelectionRange(3, 7);
  rerender('Rerendered prompt');
  assert.equal(element<HTMLTextAreaElement>('#prompt').value, 'first edit');
  assert.equal(element<HTMLTextAreaElement>('#prompt').selectionStart, 3);
  assert.equal(element<HTMLTextAreaElement>('#prompt').selectionEnd, 7);
  assert.equal(key('z', { ctrlKey: true }), false);
  assert.equal(element<HTMLTextAreaElement>('#prompt').value, 'first');
  assert.equal(remembered.draft, 'first');
  assert.equal(key('Z', { ctrlKey: true, shiftKey: true }), false);
  assert.equal(element<HTMLTextAreaElement>('#prompt').value, 'first edit');
  assert.equal(remembered.draft, 'first edit');
  assert.equal(messages.filter((message) => message.type === 'prompt').length, 0);
});

test('native beforeinput history requests use the bounded composer history', () => {
  update({ turns: [turn()] });
  edit('edited', 6);
  assert.equal(beforeInput('historyUndo', { data: null }).defaultPrevented, true);
  assert.equal(element<HTMLTextAreaElement>('#prompt').value, '');
  assert.equal(key('y', { ctrlKey: true }), false);
  assert.equal(element<HTMLTextAreaElement>('#prompt').value, 'edited');
});

test('prompt recall is one undoable edit that restores the pre-recall draft and caret', () => {
  update({ turns: [turn()], promptHistory: ['Recent prompt'] });
  edit('work in progress', 5, 5);
  const field = element<HTMLTextAreaElement>('#prompt');
  field.setSelectionRange(0, 0);
  assert.equal(key('ArrowUp'), false);
  assert.equal(field.value, 'Original prompt');
  assert.equal(key('ArrowUp'), false);
  assert.equal(field.value, 'Recent prompt');
  assert.equal(key('z', { ctrlKey: true }), false);
  assert.equal(field.value, 'work in progress');
  assert.equal(field.selectionStart, 0);
  assert.equal(field.selectionEnd, 0);
  assert.equal(remembered.draft, 'work in progress');
  assert.equal(key('y', { ctrlKey: true }), false);
  assert.equal(field.value, 'Recent prompt');
});

test('returning to the original draft during recall leaves no redundant undo step', () => {
  update({ turns: [turn()] });
  edit('draft', 5, 5);
  const field = element<HTMLTextAreaElement>('#prompt');
  field.setSelectionRange(0, 0);
  assert.equal(key('ArrowUp'), false);
  assert.equal(field.value, 'Original prompt');
  assert.equal(key('ArrowDown'), false);
  assert.equal(field.value, 'draft');
  assert.equal(key('z', { ctrlKey: true }), false);
  assert.equal(field.value, '');
});

test('Home, End, word navigation and selections are left to native textarea behavior', () => {
  const field = edit('line one\nline two', 16);
  const combinations: [string, KeyboardEventInit][] = [
    ['Home', {}],
    ['End', {}],
    ['Home', { ctrlKey: true }],
    ['End', { metaKey: true }],
    ['Home', { shiftKey: true }],
    ['End', { ctrlKey: true, shiftKey: true }],
    ['ArrowLeft', { ctrlKey: true }],
    ['ArrowRight', { metaKey: true }],
    ['ArrowUp', { ctrlKey: true }],
    ['ArrowDown', { metaKey: true }],
  ];
  for (const [value, init] of combinations) assert.equal(key(value, init), true);
  assert.equal(field.value, 'line one\nline two');
  assert.equal(messages.length, 0);
});

test('IME composition is one undo step and history keys are never intercepted mid-composition', () => {
  const field = edit('base', 4);
  field.dispatchEvent(new dom.window.CompositionEvent('compositionstart', { bubbles: true }));
  beforeInput('insertCompositionText', { isComposing: true, data: 'x' });
  field.value = 'basex';
  field.setSelectionRange(5, 5);
  field.dispatchEvent(
    new dom.window.InputEvent('input', {
      inputType: 'insertCompositionText',
      isComposing: true,
      bubbles: true,
    }),
  );
  field.dispatchEvent(
    new dom.window.CompositionEvent('compositionend', { bubbles: true, data: 'x' }),
  );
  field.dispatchEvent(
    new dom.window.InputEvent('input', { inputType: 'insertCompositionText', bubbles: true }),
  );
  assert.equal(key('z', { ctrlKey: true, isComposing: true }), true);
  assert.equal(field.value, 'basex');
  assert.equal(key('z', { ctrlKey: true }), false);
  assert.equal(field.value, 'base');
});

test('composer selection, direction and scroll survive a full rerender', () => {
  update({ turns: [turn()] });
  input('#prompt', 'scrollable text');
  const field = element<HTMLTextAreaElement>('#prompt');
  field.focus();
  field.scrollTop = 37;
  field.scrollLeft = 2;
  field.setSelectionRange(2, 5, 'backward');
  element('#context-toggle').focus();
  rerender('Rerendered selection');
  const next = element<HTMLTextAreaElement>('#prompt');
  assert.equal(dom.window.document.activeElement, element('#context-toggle'));
  assert.equal(next.value, 'scrollable text');
  assert.equal(next.selectionStart, 2);
  assert.equal(next.selectionEnd, 5);
  assert.equal(next.selectionDirection, 'backward');
  assert.equal(next.scrollTop, 37);
  assert.equal(next.scrollLeft, 2);
});

test('undo is bounded and submitting clears the composer history', () => {
  update({ sessionId: 'composer-session', turns: [turn()] });
  for (let index = 1; index <= 105; index += 1) edit('x'.repeat(index));
  const field = element<HTMLTextAreaElement>('#prompt');
  for (let index = 0; index < 105; index += 1) key('z', { ctrlKey: true });
  assert.equal(field.value, 'xxxxx');
  field.value = 'send me';
  field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  field.dispatchEvent(
    new dom.window.KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    }),
  );
  assert.deepEqual(messages.at(-1), {
    v: 1,
    type: 'prompt',
    text: 'send me',
    sessionId: 'composer-session',
  });
  assert.equal(element<HTMLTextAreaElement>('#prompt').value, '');
  assert.equal(key('z', { ctrlKey: true }), false);
  assert.equal(element<HTMLTextAreaElement>('#prompt').value, '');
});
