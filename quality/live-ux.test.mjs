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
      turnDetails: [
        {
          id: 'first',
          prompts: 1,
          answers: 1,
          activities: 1,
          tools: 1,
          answerLast: true,
          activityBeforeAnswer: true,
          toolsInsideActivity: true,
          labels: 2,
        },
        {
          id: 'second',
          prompts: 1,
          answers: 1,
          activities: 0,
          tools: 0,
          answerLast: true,
          activityBeforeAnswer: true,
          toolsInsideActivity: true,
          labels: 0,
        },
      ],
      overflow: false,
    },
    composer: {
      visible: true,
      tag: 'TEXTAREA',
      height: 80,
      draft: '',
      send: 1,
      sendLabel: 'Send',
      sendDisabled: true,
      stop: 0,
      stopLabel: '',
      stopDisabled: true,
      queued: 0,
      queueControls: 0,
      context: 1,
      contextExpanded: 'false',
    },
    approvals: [],
    questions: [],
    sessionManager: { open: 0, search: 0, rows: 0, actions: 0 },
    terminals: [
      {
        id: 'terminal-a',
        panes: 1,
        outputs: 1,
        command: 'printf',
        output: '',
        liveHidden: true,
        truncatedHidden: true,
      },
    ],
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
  approval.approvals.push({
    visible: true,
    buttons: 1,
    buttonLabels: [''],
    text: 10,
  });
  assert.throws(() => assertLiveUx(approval), /unlabeled/);
  const overflow = snapshot();
  overflow.layout.overflow = true;
  assert.throws(() => assertLiveUx(overflow), /overflow/);
});

test('live UX rejects stale composer state and misordered turn content', () => {
  const stop = snapshot();
  stop.composer.stop = 1;
  assert.throws(() => assertLiveUx(stop), /Stop control/);
  const enabled = snapshot();
  enabled.composer.sendDisabled = false;
  assert.throws(() => assertLiveUx(enabled), /empty draft/);
  const order = snapshot();
  order.transcript.turnDetails[0].answerLast = false;
  assert.throws(() => assertLiveUx(order), /last turn child/);
  const nested = snapshot();
  nested.transcript.turnDetails[0].toolsInsideActivity = false;
  assert.throws(() => assertLiveUx(nested), /inside their activity/);
  const terminal = snapshot();
  terminal.terminals[0].liveHidden = false;
  assert.throws(() => assertLiveUx(terminal), /live badge/);
});
