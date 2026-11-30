import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { approvalFrame } from './native-frame.mjs';

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return undefined;
  }
}

async function waitForReady(ready, resultFile, failureFile, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await readJson(resultFile);
    if (result && result.passed !== true) return { skipped: 'test-failed' };
    if (await readJson(failureFile)) return { skipped: 'test-failed' };
    if (await readJson(ready)) return {};
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return { skipped: 'test-not-ready' };
}

export async function connectWorkbench(userData) {
  const active = await readFile(path.join(userData, 'DevToolsActivePort'), 'utf8');
  const port = Number(active.split('\n')[0]);
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const context = browser.contexts()[0];
  const page = context.pages()[0] ?? (await context.waitForEvent('page'));
  page.setDefaultTimeout(15000);
  return { browser, page };
}

async function collectSnapshot(frame) {
  return frame.evaluate(() => {
    const all = (selector) => [...globalThis.document.querySelectorAll(selector)];
    const visible = (element) => Boolean(element?.getClientRects().length);
    const rect = (element) => {
      const box = element.getBoundingClientRect();
      return { width: box.width, height: box.height, top: box.top, bottom: box.bottom };
    };
    const turns = all('.turn');
    const ids = turns.map((turn) => turn.dataset.turnId);
    const transcript = globalThis.document.querySelector('.transcript');
    const composer = globalThis.document.querySelector('#prompt');
    return {
      transcript: {
        count: all('.transcript').length,
        turns: turns.length,
        duplicateIds: ids.filter((id, index) => id && ids.indexOf(id) !== index),
        promptRows: all('.prompt-row').length,
        answers: all('.assistant-answer').length,
        activities: all('.activity').length,
        tools: all('.tool').length,
        overflow: transcript ? transcript.scrollWidth > transcript.clientWidth + 1 : false,
      },
      composer: {
        visible: visible(composer),
        tag: composer?.tagName,
        height: composer ? rect(composer).height : 0,
        send: all('.send').length,
        stop: all('[data-action="cancel"]').length,
        context: all('#context-toggle').length,
      },
      approvals: all('.approval-card[data-approval-id]').map((card) => ({
        visible: visible(card),
        buttons: card.querySelectorAll('[data-approval]').length,
        text: card.innerText.length,
      })),
      questions: all('.question-card[data-question-id]').map((card) => ({
        visible: visible(card),
        submit: card.querySelectorAll('[data-question-submit]').length,
        custom: card.querySelectorAll('#question-custom').length,
      })),
      sessionManager: {
        open: all('.session-manager').filter(visible).length,
        search: all('#session-search').length,
      },
      terminals: all('.terminal-tool').map((card) => ({
        id: card.dataset.terminalBlock,
        outputs: card.querySelectorAll('.tool-output').length,
      })),
      layout: {
        width: globalThis.document.documentElement.clientWidth,
        height: globalThis.document.documentElement.clientHeight,
        overflow:
          globalThis.document.documentElement.scrollWidth >
          globalThis.document.documentElement.clientWidth + 1,
      },
    };
  });
}

export function assertLiveUx(snapshot) {
  const checks = [];
  assert.equal(snapshot.transcript.count, 1, 'One transcript is required.');
  assert.ok(snapshot.transcript.turns >= 1, 'At least one live turn is required.');
  assert.deepEqual(snapshot.transcript.duplicateIds, [], 'Turn ids must be unique.');
  assert.equal(
    snapshot.transcript.promptRows,
    snapshot.transcript.turns,
    'Every turn needs one prompt row.',
  );
  assert.ok(snapshot.transcript.answers >= 1, 'A completed live turn needs an answer.');
  assert.ok(
    snapshot.transcript.answers <= snapshot.transcript.turns,
    'Answer count cannot exceed turn count.',
  );
  assert.equal(snapshot.transcript.overflow, false, 'Transcript must not overflow horizontally.');
  checks.push('transcript hierarchy');
  assert.equal(snapshot.composer.visible, true, 'Composer must stay visible.');
  assert.equal(snapshot.composer.tag, 'TEXTAREA', 'Composer must remain an editable textarea.');
  assert.ok(
    snapshot.composer.height >= 40 && snapshot.composer.height <= 240,
    'Composer height out of bounds.',
  );
  assert.ok(snapshot.composer.send + snapshot.composer.stop > 0, 'Send or Stop must be available.');
  assert.equal(snapshot.composer.context, 1, 'Context control must exist.');
  checks.push('composer and stop controls');
  for (const approval of snapshot.approvals)
    assert.ok(approval.buttons >= 1 && approval.text > 0, 'Approval cards need explicit actions.');
  for (const question of snapshot.questions)
    assert.ok(question.custom >= 1, 'Question cards need a free-text control.');
  checks.push('approval and question scope');
  if (snapshot.sessionManager.open)
    assert.ok(snapshot.sessionManager.search >= 1, 'Open session manager needs search.');
  checks.push('session manager');
  const terminalIds = snapshot.terminals.map((terminal) => terminal.id);
  assert.equal(new Set(terminalIds).size, terminalIds.length, 'Terminal cards must be unique.');
  for (const terminal of snapshot.terminals)
    assert.equal(terminal.outputs, 1, 'Each terminal card needs one output pane.');
  checks.push('live terminal ownership');
  assert.equal(snapshot.layout.overflow, false, 'Workbench must not overflow horizontally.');
  checks.push('layout');
  return checks;
}

async function capture(page, output, name) {
  const file = path.join(output, `${name}.png`);
  await page.screenshot({ path: file });
  await chmod(file, 0o600);
  return path.basename(file);
}

export async function driveLiveUX({
  userData,
  report,
  ready,
  done,
  output,
  resultFile,
  scenario,
  model,
  timeoutMs = 90_000,
}) {
  const outputDir = output ?? path.join(path.dirname(report), 'ux');
  await mkdir(outputDir, { recursive: true, mode: 0o700 });
  const result = { scenario, model, passed: false, checks: [], screenshots: [] };
  const finish = async (extra = {}) => {
    await writeFile(path.join(outputDir, 'result.json'), JSON.stringify({ ...result, ...extra }), {
      mode: 0o600,
    });
    if (done) await writeFile(done, JSON.stringify({ passed: result.passed }), { mode: 0o600 });
  };
  const readiness = await waitForReady(ready, resultFile, `${report}.failure.json`, timeoutMs);
  if (readiness.skipped) {
    await finish({ skipped: readiness.skipped });
    return;
  }
  const { browser, page } = await connectWorkbench(userData);
  try {
    const frame = await approvalFrame(page, '#prompt');
    await frame.locator('.transcript .turn').first().waitFor({ state: 'visible' });
    const snapshot = await collectSnapshot(frame);
    result.screenshots.push(await capture(page, outputDir, scenario.replaceAll('/', '-')));
    result.checks = assertLiveUx(snapshot);
    result.passed = true;
    await finish();
  } catch (error) {
    result.error = String(error);
    await finish();
    throw error;
  } finally {
    await browser.close();
  }
}
