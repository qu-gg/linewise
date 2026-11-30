import assert from 'node:assert/strict';
import test from 'node:test';
import { assertLiveUx } from '../scripts/live-ux.mjs';

function snapshot() {
  return {
    transcript: {
      count: 1,
      turns: 2,
      duplicateIds: [],
      promptRows: 2,
      answers: 2,
      activities: 1,
      tools: 1,
      overflow: false,
    },
    composer: { visible: true, tag: 'TEXTAREA', height: 80, send: 1, stop: 0, context: 1 },
    approvals: [],
    questions: [],
    sessionManager: { open: 0, search: 0 },
    terminals: [{ id: 'terminal-a', outputs: 1 }],
    layout: { width: 1440, height: 900, overflow: false },
  };
}

test('live UX accepts a stable transcript and reports its semantic checks', () => {
  const checks = assertLiveUx(snapshot());
  assert.deepEqual(checks, [
    'transcript hierarchy',
    'composer and stop controls',
    'approval and question scope',
    'session manager',
    'live terminal ownership',
    'layout',
  ]);
});

test('live UX rejects duplicate hierarchy, clipped composer, and terminal duplication', () => {
  const duplicate = snapshot();
  duplicate.transcript.duplicateIds = ['same'];
  assert.throws(() => assertLiveUx(duplicate), /unique/);
  const clipped = snapshot();
  clipped.composer.height = 400;
  assert.throws(() => assertLiveUx(clipped), /Composer height/);
  const missingAnswer = snapshot();
  missingAnswer.transcript.answers = 3;
  assert.throws(() => assertLiveUx(missingAnswer), /exceed/);
  const terminal = snapshot();
  terminal.terminals[0].outputs = 2;
  assert.throws(() => assertLiveUx(terminal), /one output pane/);
  const approval = snapshot();
  approval.approvals.push({ visible: true, buttons: 0, text: 10 });
  assert.throws(() => assertLiveUx(approval), /explicit actions/);
  const overflow = snapshot();
  overflow.layout.overflow = true;
  assert.throws(() => assertLiveUx(overflow), /overflow/);
});
