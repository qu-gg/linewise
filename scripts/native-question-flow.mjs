import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { approvalFrame, signalFile } from './native-dialogs.mjs';

export async function driveInlineQuestionFlow(page, workspace, output, capture) {
  await signalFile(path.join(workspace, 'native-ux-inline-ready.json'));
  await writeFile(path.join(workspace, 'native-ux-inline-go'), 'go', { mode: 0o600 });
  const frame = await approvalFrame(page, '.question-card[data-question-id]');
  await frame.locator('#question-option-0').check();
  await frame.getByRole('button', { name: 'Next', exact: true }).press('Enter');
  await frame.getByRole('button', { name: 'Submit', exact: true }).press('Enter');
  await frame.getByRole('heading', { name: 'Confirm', exact: true }).waitFor();
  await capture(page, output, 'question-inline-second');
  await frame.locator('#question-option-0').check();
  await frame.getByRole('button', { name: 'Next', exact: true }).press('Enter');
  await frame.getByRole('button', { name: 'Submit', exact: true }).press('Enter');
  await signalFile(path.join(workspace, 'native-ux-inline-done'));
  const lastTurn = frame.locator('.turn').last();
  await lastTurn.getByRole('region', { name: 'Answers Submitted', exact: true }).nth(1).waitFor();
  const order = await lastTurn.evaluate((turn) =>
    [...turn.children]
      .filter(
        (child) =>
          child.classList.contains('activity') || child.classList.contains('question-result'),
      )
      .map((child) => (child.classList.contains('activity') ? 'activity' : 'question-result')),
  );
  while (order.at(-1) === 'activity') order.pop();
  assert.deepEqual(order, ['activity', 'question-result', 'activity', 'question-result']);
  assert.deepEqual(await lastTurn.locator('.question-result-preview').allTextContents(), [
    'Format: Inline A',
    'Confirm: Continue',
  ]);
  assert.equal(
    await lastTurn.locator('.question-result input, .question-result button').count(),
    0,
  );
  await capture(page, output, 'question-inline-results');
  await writeFile(path.join(workspace, 'native-ux-inline-visible'), 'visible', { mode: 0o600 });
}
