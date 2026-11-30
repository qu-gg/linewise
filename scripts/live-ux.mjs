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

async function collectTranscript(frame) {
  return frame.evaluate(() => {
    const all = (selector) => [...globalThis.document.querySelectorAll(selector)];
    const turns = all('.turn');
    const ids = turns.map((turn) => turn.dataset.turnId);
    const transcript = globalThis.document.querySelector('.transcript');
    const turnDetails = turns.map((turn) => {
      const children = [...turn.children];
      const answer = turn.querySelector('.assistant-answer');
      const activities = [...turn.querySelectorAll('.activity')];
      const tools = [...turn.querySelectorAll('.tool')];
      const answerIndex = answer ? children.indexOf(answer) : -1;
      const activityIndexes = activities.map((activity) => children.indexOf(activity));
      return {
        id: turn.dataset.turnId,
        prompts: turn.querySelectorAll('.prompt-row').length,
        answers: answer ? 1 : 0,
        activities: activities.length,
        tools: tools.length,
        answerLast: answer ? answerIndex === children.length - 1 : true,
        activityBeforeAnswer: answer
          ? activityIndexes.every((index) => index < 0 || index < answerIndex)
          : true,
        toolsInsideActivity: tools.every((tool) => Boolean(tool.closest('.activity-body'))),
        labels: [...turn.querySelectorAll('.activity-label, .tool-chain-label, .tool > summary')]
          .map((element) => element.textContent.trim())
          .filter(Boolean).length,
      };
    });
    return {
      count: all('.transcript').length,
      turns: turns.length,
      duplicateIds: ids.filter((id, index) => id && ids.indexOf(id) !== index),
      promptRows: all('.prompt-row').length,
      answers: all('.assistant-answer').length,
      activities: all('.activity').length,
      tools: all('.tool').length,
      turnDetails,
      overflow: transcript ? transcript.scrollWidth > transcript.clientWidth + 1 : false,
    };
  });
}

async function collectComposer(frame) {
  return frame.evaluate(() => {
    const all = (selector) => [...globalThis.document.querySelectorAll(selector)];
    const composer = globalThis.document.querySelector('#prompt');
    const send = globalThis.document.querySelector('.send');
    const stop = globalThis.document.querySelector('[data-action="cancel"]');
    const toggle = globalThis.document.querySelector('#context-toggle');
    const buttonState = (element) => ({
      label: (element?.getAttribute('aria-label') || element?.textContent || '').trim(),
      disabled: element?.disabled === true,
    });
    const box = composer?.getBoundingClientRect();
    return {
      visible: Boolean(composer?.getClientRects().length),
      tag: composer?.tagName,
      height: box?.height ?? 0,
      draft: composer?.value ?? '',
      send: all('.send').length,
      sendLabel: buttonState(send).label,
      sendDisabled: buttonState(send).disabled,
      stop: stop ? 1 : 0,
      stopLabel: buttonState(stop).label,
      stopDisabled: buttonState(stop).disabled,
      queued: all('.queued-prompt').length,
      queueControls: all(
        '.follow-ups [data-action="resumeQueue"], .follow-ups [data-action="clearQueue"]',
      ).length,
      context: all('#context-toggle').length,
      contextExpanded: toggle?.getAttribute('aria-expanded'),
    };
  });
}

async function collectApprovals(frame) {
  return frame.evaluate(() =>
    [...globalThis.document.querySelectorAll('.approval-card[data-approval-id]')].map((card) => ({
      visible: Boolean(card.getClientRects().length),
      buttons: card.querySelectorAll('[data-approval]').length,
      buttonLabels: [...card.querySelectorAll('[data-approval]')].map((button) =>
        button.textContent.trim(),
      ),
      text: card.innerText.length,
    })),
  );
}

async function collectQuestions(frame) {
  return frame.evaluate(() =>
    [...globalThis.document.querySelectorAll('.question-card[data-question-id]')].map((card) => ({
      visible: Boolean(card.getClientRects().length),
      submit: card.querySelectorAll('[data-question-submit]').length,
      submitLabels: [...card.querySelectorAll('[data-question-submit]')].map((button) =>
        button.textContent.trim(),
      ),
      custom: card.querySelectorAll('#question-custom').length,
    })),
  );
}

async function collectSessionManager(frame) {
  return frame.evaluate(() => {
    const all = (selector) => [...globalThis.document.querySelectorAll(selector)];
    return {
      open: all('.session-manager').filter((element) => element.getClientRects().length).length,
      search: all('#session-search').length,
      rows: all('.session-row').length,
      actions: all('.session-row-actions button').length,
    };
  });
}

async function collectTerminals(frame) {
  return frame.evaluate(() =>
    [...globalThis.document.querySelectorAll('.terminal-tool')].map((card) => ({
      id: card.dataset.terminalBlock,
      panes: card.querySelectorAll('.terminal-pane').length,
      outputs: card.querySelectorAll('.tool-output').length,
      command: card.querySelector('.terminal-heading code')?.textContent.trim() ?? '',
      output: card.querySelector('.tool-output')?.textContent ?? '',
      liveHidden: card.querySelector('.terminal-live')?.hidden ?? true,
      truncatedHidden: card.querySelector('.terminal-truncated')?.hidden ?? true,
    })),
  );
}

async function collectLayout(frame) {
  return frame.evaluate(() => ({
    width: globalThis.document.documentElement.clientWidth,
    height: globalThis.document.documentElement.clientHeight,
    overflow:
      globalThis.document.documentElement.scrollWidth >
      globalThis.document.documentElement.clientWidth + 1,
  }));
}

async function collectSnapshot(frame) {
  const [transcript, composer, approvals, questions, sessionManager, terminals, layout] =
    await Promise.all([
      collectTranscript(frame),
      collectComposer(frame),
      collectApprovals(frame),
      collectQuestions(frame),
      collectSessionManager(frame),
      collectTerminals(frame),
      collectLayout(frame),
    ]);
  return { transcript, composer, approvals, questions, sessionManager, terminals, layout };
}

function assertTranscriptUx(snapshot) {
  const transcript = snapshot.transcript;
  assert.equal(transcript.count, 1, 'One transcript is required.');
  assert.ok(transcript.turns >= 1, 'At least one live turn is required.');
  assert.deepEqual(transcript.duplicateIds, [], 'Turn ids must be unique.');
  assert.equal(transcript.promptRows, transcript.turns, 'Every turn needs one prompt row.');
  assert.ok(transcript.answers >= 1, 'A completed live turn needs an answer.');
  assert.ok(transcript.answers <= transcript.turns, 'Answer count cannot exceed turn count.');
  for (const turn of transcript.turnDetails) {
    assert.equal(turn.prompts, 1, 'Every turn must render exactly one prompt row.');
    assert.ok(turn.answers <= 1, 'Every turn may render at most one answer.');
    assert.equal(turn.answerLast, true, 'The answer must be the last turn child.');
    assert.equal(
      turn.activityBeforeAnswer,
      true,
      'Activity must precede the answer within its turn.',
    );
    assert.equal(
      turn.toolsInsideActivity,
      true,
      'Tool cards must remain inside their activity group.',
    );
    if (turn.activities > 0 || turn.tools > 0)
      assert.ok(turn.labels > 0, 'Rendered activity and tool cards need visible labels.');
  }
  assert.equal(transcript.overflow, false, 'Transcript must not overflow horizontally.');
  return 'transcript hierarchy';
}

function assertComposerUx(snapshot) {
  const composer = snapshot.composer;
  assert.equal(composer.visible, true, 'Composer must stay visible.');
  assert.equal(composer.tag, 'TEXTAREA', 'Composer must remain an editable textarea.');
  assert.ok(composer.height >= 40 && composer.height <= 240, 'Composer height out of bounds.');
  assert.equal(composer.send, 1, 'Completed transcript needs one send control.');
  assert.equal(composer.stop, 0, 'Completed transcript must not retain a Stop control.');
  assert.ok(
    ['Send', 'Queue Follow-up'].includes(composer.sendLabel),
    'Send control needs an idle label.',
  );
  assert.equal(
    composer.sendDisabled,
    composer.draft.trim() === '',
    'Send state must follow the empty draft state.',
  );
  assert.equal(composer.context, 1, 'Context control must exist.');
  if (composer.queued > 0)
    assert.ok(composer.queueControls >= 1, 'Queued prompts need explicit controls.');
  return 'composer and stop controls';
}

function assertCardsUx(snapshot) {
  for (const approval of snapshot.approvals) {
    assert.ok(approval.buttons >= 1 && approval.text > 0, 'Approval cards need explicit actions.');
    assert.equal(
      approval.buttonLabels.length,
      approval.buttons,
      'Every approval action needs a label.',
    );
    assert.ok(
      approval.buttonLabels.every((label) => label.length > 0),
      'Approval actions cannot be unlabeled.',
    );
  }
  for (const question of snapshot.questions) {
    assert.ok(question.custom >= 1, 'Question cards need a free-text control.');
    assert.ok(question.submit >= 1, 'Question cards need an explicit submit action.');
    assert.ok(
      question.submitLabels.every((label) => label.length > 0),
      'Question submit actions cannot be unlabeled.',
    );
  }
  return 'approval and question scope';
}

function assertSessionUx(snapshot) {
  if (snapshot.sessionManager.open) {
    assert.ok(snapshot.sessionManager.search >= 1, 'Open session manager needs search.');
    assert.ok(snapshot.sessionManager.rows >= 1, 'Open session manager needs session rows.');
  }
  return 'session manager';
}

function assertTerminalUx(snapshot) {
  const terminalIds = snapshot.terminals.map((terminal) => terminal.id);
  assert.equal(new Set(terminalIds).size, terminalIds.length, 'Terminal cards must be unique.');
  for (const terminal of snapshot.terminals) {
    assert.equal(terminal.outputs, 1, 'Each terminal card needs one output pane.');
    assert.equal(terminal.panes, 1, 'Each terminal card needs one terminal pane.');
    assert.ok(terminal.command.length > 0, 'Each terminal card needs its command heading.');
    assert.equal(terminal.liveHidden, true, 'Completed terminals must not show a live badge.');
    assert.equal(
      terminal.truncatedHidden,
      true,
      'Completed terminal output must not claim truncation.',
    );
  }
  return 'live terminal ownership';
}

function assertLayoutUx(snapshot) {
  assert.equal(snapshot.layout.overflow, false, 'Workbench must not overflow horizontally.');
  return 'layout';
}

export function assertLiveUx(snapshot) {
  return [
    assertTranscriptUx(snapshot),
    assertComposerUx(snapshot),
    assertCardsUx(snapshot),
    assertSessionUx(snapshot),
    assertTerminalUx(snapshot),
    assertLayoutUx(snapshot),
  ];
}

async function inspectComposer(frame) {
  const prompt = frame.locator('#prompt');
  await prompt.fill('LIVE_UX_DRAFT_PROBE');
  const send = frame.locator('.send');
  const label = (await send.getAttribute('aria-label')) ?? '';
  const enabled = await send.isEnabled();
  await prompt.fill('');
  const emptyDisabled = await send.isDisabled();
  return { label, enabled, emptyDisabled };
}

function assertComposerInteraction(interaction) {
  assert.equal(interaction.label, 'Send', 'Idle composer must label its send action.');
  assert.equal(interaction.enabled, true, 'A non-empty draft must enable sending.');
  assert.equal(interaction.emptyDisabled, true, 'An empty draft must disable sending.');
  return ['composer draft enablement'];
}

async function inspectContext(frame, page, output, result) {
  const toggle = frame.locator('#context-toggle');
  await toggle.evaluate((element) => element.click());
  const dialog = frame.locator('.context-popover');
  await dialog.waitFor({ state: 'visible' });
  const context = {
    visible: true,
    cost: (await dialog.locator('.session-cost dd').textContent()) ?? '',
    usage: (await dialog.locator('.context-numbers').textContent()) ?? '',
    percent: (await dialog.locator('.context-numbers > :last-child').textContent()) ?? '',
    max: Number(await dialog.locator('.context-progress').getAttribute('max')),
    value: Number(await dialog.locator('.context-progress').getAttribute('value')),
    overflow: await dialog.evaluate((element) => element.scrollWidth > element.clientWidth + 1),
  };
  const box = await dialog.boundingBox();
  const viewport = await page.evaluate(() => ({
    width: globalThis.innerWidth,
    height: globalThis.innerHeight,
  }));
  assert.ok(box, 'Context popover needs layout bounds.');
  assert.ok(viewport.width > 0 && viewport.height > 0, 'Context popover needs a viewport.');
  context.bounds = {
    left: box.x,
    top: box.y,
    right: box.x + box.width,
    bottom: box.y + box.height,
  };
  context.viewport = viewport;
  context.invalid = /NaN|Infinity|undefined/.test(await dialog.innerText());
  context.expanded = await toggle.getAttribute('aria-expanded');
  context.screenshot = await capture(page, output, 'context');
  result.screenshots.push(context.screenshot);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  context.closed = (await toggle.getAttribute('aria-expanded')) === 'false';
  return context;
}

function assertContext(context) {
  assert.equal(context.visible, true, 'Context popover must open.');
  assert.equal(context.expanded, 'true', 'Context toggle must expose its expanded state.');
  assert.equal(context.closed, true, 'Escape must close the context popover.');
  assert.equal(context.invalid, false, 'Context values cannot render NaN, Infinity or undefined.');
  assert.ok(context.cost.length > 0, 'Context popover needs a cost value.');
  assert.ok(context.usage.length > 0, 'Context popover needs a usage value.');
  assert.ok(Number.isFinite(context.max) && context.max > 0, 'Context progress needs a bound.');
  assert.ok(
    Number.isFinite(context.value) && context.value >= 0 && context.value <= context.max,
    'Context progress must stay within its bound.',
  );
  if (/tokens/.test(context.usage))
    assert.match(context.percent, /^\d+%$/, 'Reported usage needs a numeric percentage.');
  if (/Auto-compacts at/.test(context.details))
    assert.match(
      context.details,
      /Auto-compacts at[\d,]+ tokens/,
      'Auto-compaction threshold must be a token count.',
    );
  assert.ok(
    context.bounds.left >= 0 &&
      context.bounds.top >= 0 &&
      context.bounds.right <= context.viewport.width &&
      context.bounds.bottom <= context.viewport.height,
    'Context popover must stay inside the workbench viewport.',
  );
  assert.equal(context.overflow, false, 'Context popover must not overflow horizontally.');
  return ['context cost and usage', 'context compaction threshold'];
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
    const interaction = await inspectComposer(frame);
    const context = await inspectContext(frame, page, outputDir, result);
    result.checks = [
      ...assertLiveUx(snapshot),
      ...assertComposerInteraction(interaction),
      ...assertContext(context),
    ];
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
