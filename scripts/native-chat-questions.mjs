import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { approvalFrame } from './native-frame.mjs';

async function submitChatQuestion(frame, header, choose = [], text) {
  const card = frame.locator('.question-card[data-question-id]');
  await card.getByText(header, { exact: true }).waitFor({ state: 'visible', timeout: 60000 });
  for (const label of choose) await card.getByText(label, { exact: true }).click();
  if (text !== undefined) await card.locator('#question-custom').fill(text);
  await card.getByRole('button', { name: 'Next', exact: true }).click();
  await card.locator('.question-review').waitFor({ state: 'visible' });
  await card.getByRole('button', { name: 'Submit', exact: true }).click();
  await card.waitFor({ state: 'hidden' });
}

export async function chooseChatQuestions(page, workspace, output, capture) {
  const attention = page.getByRole('button', { name: 'Answer Questions', exact: true });
  if (await attention.isVisible().catch(() => false)) await attention.click();
  let frame = await approvalFrame(page, '.question-card[data-question-id]');
  await submitChatQuestion(frame, 'Parity Choice', ['JSON']);
  frame = await approvalFrame(page, '.question-card[data-question-id]');
  await submitChatQuestion(frame, 'Parity Many', ['Diagnostics', 'Tests']);
  frame = await approvalFrame(page, '.question-card[data-question-id]');
  await submitChatQuestion(frame, 'Parity Text', [], 'Exact native user answer');
  frame = await approvalFrame(page, '.question-card[data-question-id]');
  let card = frame.locator('.question-card[data-question-id]');
  await card.getByText('Parity Dismiss', { exact: true }).waitFor({ state: 'visible' });
  await card.getByRole('button', { name: 'Cancel', exact: true }).click();
  await card.waitFor({ state: 'hidden' });
  frame = await approvalFrame(page, '.question-card[data-question-id]');
  card = frame.locator('.question-card[data-question-id]');
  await card.getByText('Parity Stop', { exact: true }).waitFor({ state: 'visible' });
  await writeFile(path.join(workspace, 'native-question-stop'), 'stop', { mode: 0o600 });
  await card.waitFor({ state: 'hidden' });
  if (capture) await capture(page, output, 'questions-chat');
}
