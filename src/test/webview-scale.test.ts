import test from 'node:test';
import assert from 'node:assert/strict';
import {
  dom,
  update,
  element,
  input,
  message,
  messages,
  turn,
  remembered,
} from './webview-setup.js';
const chrome = (overrides: Record<string, unknown> = {}) => ({
  configs: [],
  sessionId: 'patch-session',
  session: 'Test',
  workspace: 'workspace',
  host: 'Local',
  connected: true,
  busy: false,
  connecting: false,
  canHistory: true,
  canCompact: true,
  canInspectContext: true,
  ...overrides,
});

test('500-turn Webview rerender preserves draft, caret and complete transcript within a coarse budget', (context) => {
  const turns = Array.from({ length: 500 }, (_, index) => ({
    ...turn([
      { id: `answer-${index}`, kind: 'text', text: `Answer ${index}: ${'content '.repeat(64)}` },
    ]),
    id: `turn-${index}`,
    prompt: `Prompt ${index}`,
  }));
  const started = performance.now();
  update({ turns });
  const rendered = performance.now();
  input('#prompt', 'retained draft');
  const composer = element<HTMLTextAreaElement>('#prompt');
  composer.focus();
  composer.setSelectionRange(3, 8);
  update({
    turns: turns.map((current, index) =>
      index === 499 ? { ...current, prompt: 'Updated final prompt' } : current,
    ),
  });
  const rerendered = performance.now();
  assert.equal(dom.window.document.querySelectorAll('.turn').length, 500);
  assert.match(element('.transcript').textContent!, /Updated final prompt/);
  assert.equal(element<HTMLTextAreaElement>('#prompt').value, 'retained draft');
  assert.equal(element<HTMLTextAreaElement>('#prompt').selectionStart, 3);
  assert.equal(element<HTMLTextAreaElement>('#prompt').selectionEnd, 8);
  assert.ok(rendered - started < 10000);
  assert.ok(rerendered - rendered < 10000);
  context.diagnostic(
    JSON.stringify({ turns: 500, renderMs: rendered - started, rerenderMs: rerendered - rendered }),
  );
});

test('webview frame telemetry posts only when diagnostics are enabled', () => {
  update({ turns: [turn()] });
  assert.equal(
    messages.some((message) => message.type === 'perfFrame'),
    false,
  );
  update({ turns: [turn()], diagnostics: true });
  const frame = messages.find((message) => message.type === 'perfFrame') as
    { frameMs?: unknown } | undefined;
  assert.ok(frame);
  assert.equal(typeof frame.frameMs, 'number');
  assert.ok(Number.isFinite(frame.frameMs));
});

test('state patches merge only changed turns and chrome', () => {
  update({ turns: [turn()], sessionId: 'patch-session', busy: false });
  const updated = turn([{ id: 'answer', kind: 'text', text: 'Patched answer' }]);
  message({
    type: 'statePatch',
    state: {
      turns: [{ ...updated, id: 'turn', revision: 2, prompt: 'Patched prompt' }],
      chrome: chrome({ busy: true }),
      hiddenTurns: 3,
    },
  });
  assert.equal(dom.window.document.querySelectorAll('.turn').length, 1);
  assert.match(element('.transcript').textContent!, /Patched prompt/);
  assert.match(element('.transcript').textContent!, /Patched answer/);
  assert.equal(
    dom.window.document.querySelector('[data-action="cancel"]')?.hasAttribute('disabled'),
    false,
  );
});

test('block patches merge changed blocks without resending the turn', () => {
  update({
    turns: [
      turn([
        { id: 'first', kind: 'text', text: 'Retained first block' },
        { id: 'second', kind: 'text', text: 'Old second block' },
      ]),
    ],
    sessionId: 'patch-session',
    busy: false,
  });
  message({
    type: 'statePatch',
    state: {
      turns: [
        {
          id: 'turn',
          revision: 2,
          blockPatches: [
            { index: 1, block: { id: 'second', kind: 'text', text: 'New second block' } },
          ],
          blockCount: 2,
        },
      ],
    },
  });
  const text = element('.transcript').textContent!;
  assert.match(text, /Retained first block/);
  assert.match(text, /New second block/);
  assert.doesNotMatch(text, /Old second block/);
});

test('stream patches preserve a reader offset and follow only at the transcript bottom', () => {
  update({ turns: [turn()], sessionId: 'scroll-session', busy: true });
  const transcript = element('.transcript');
  Object.defineProperty(transcript, 'scrollHeight', { configurable: true, value: 1000 });
  Object.defineProperty(transcript, 'clientHeight', { configurable: true, value: 100 });
  transcript.scrollTop = 300;
  message({
    type: 'statePatch',
    state: { turns: [{ ...turn(), revision: 2 }] },
  });
  assert.equal(transcript.scrollTop, 300);
  transcript.scrollTop = 960;
  message({
    type: 'statePatch',
    state: { turns: [{ ...turn(), revision: 3 }] },
  });
  assert.equal(transcript.scrollTop, 1000);
});

test('confirmed session removal clears its remembered draft without clearing the active composer', () => {
  update({ sessionId: 'old-session', sessionIds: ['old-session', 'active-session'] });
  input('#prompt', 'private old draft');
  update({ sessionId: 'active-session' });
  input('#prompt', 'active draft');
  assert.equal(remembered.drafts!['old-session'], 'private old draft');
  update({ sessionIds: ['active-session'] });
  assert.equal(remembered.drafts!['old-session'], undefined);
  assert.equal(element<HTMLTextAreaElement>('#prompt').value, 'active draft');
  update({ sessionId: 'replacement', sessionIds: ['replacement'] });
  assert.equal(element<HTMLTextAreaElement>('#prompt').value, '');
});

test('state patches clear chrome keys explicitly nulled by the host', () => {
  update({ contextOffer: { id: 'offer', uri: 'file:///workspace/file.ts', label: 'file.ts' } });
  assert.equal(element('.context-offer').isConnected, true);
  message({ type: 'statePatch', state: { chrome: chrome({ contextOffer: null }) } });
  assert.equal(dom.window.document.querySelector('.context-offer'), null);
});
