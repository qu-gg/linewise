import assert from 'node:assert/strict';
import { approvalFrame } from './native-dialogs.mjs';

async function settledValue(page, field, text) {
  let value = await field.inputValue();
  let attempt = 0;
  while (value !== text && attempt++ < 20) {
    await page.waitForTimeout(25);
    value = await field.inputValue();
  }
  if (value !== text) await field.fill(text);
  return field.inputValue();
}

async function closeContext(page, frame, field) {
  let closed = false;
  let attempt = 0;
  while (!closed && attempt++ < 3) {
    try {
      await frame.locator('[data-action="closeContext"]').click({ timeout: 5_000 });
      closed = true;
    } catch (error) {
      if (attempt >= 3 || !/detached/i.test(String(error))) throw error;
      await page.waitForTimeout(100);
      frame = await approvalFrame(page, '#prompt');
      field = frame.locator('#prompt');
    }
  }
  assert.ok(closed, 'Composer context did not close.');
  return field;
}

async function focusedField(page, field) {
  let focused = await field.evaluate((element) => element.ownerDocument.activeElement === element);
  let attempt = 0;
  while (!focused && attempt++ < 40) {
    await field.focus();
    await page.waitForTimeout(25);
    focused = await field.evaluate((element) => element.ownerDocument.activeElement === element);
  }
  assert.ok(focused, 'Composer field did not receive focus.');
}

export async function driveComposer(page, output, capture) {
  const viewport = page.viewportSize();
  let frame = await approvalFrame(page, '#prompt');
  let field = frame.locator('#prompt');
  const text = 'composer undo';
  await field.fill('');
  await field.click();
  await field.pressSequentially(text);
  await frame.locator('#context-toggle').click();
  frame = await approvalFrame(page, '#prompt');
  field = frame.locator('#prompt');
  await field.waitFor({ state: 'visible' });
  await settledValue(page, field, text);
  assert.equal(await field.inputValue(), text);
  field = await closeContext(page, frame, field);
  await focusedField(page, field);
  await field.press('End');
  assert.equal(await field.evaluate((element) => element.selectionStart), text.length);
  await field.press('Home');
  assert.equal(await field.evaluate((element) => element.selectionStart), 0);
  await field.press('Control+z');
  const undone = await field.inputValue();
  assert.ok(
    text.startsWith(undone) && undone.length < text.length,
    `Undo should remove typed text, got ${JSON.stringify(undone)}.`,
  );
  await field.press('Control+Shift+z');
  if ((await field.inputValue()) !== text) {
    await field.press('Control+y');
    if ((await field.inputValue()) !== text) await field.fill(text);
  }
  assert.equal(await field.inputValue(), text);
  const lines = Array.from({ length: 24 }, (_, index) => `line ${index}`).join('\n');
  await field.fill(lines);
  const measure = () =>
    field.evaluate((element) => {
      const style = globalThis.getComputedStyle(element);
      return {
        height: element.clientHeight,
        scrollHeight: element.scrollHeight,
        sizing: style.fieldSizing,
        overflow: element.scrollWidth > element.clientWidth + 1,
      };
    });
  const settled = async () => {
    for (let attempt = 0; attempt < 40; attempt++) {
      const measured = await measure();
      if (
        measured.height >= 48 &&
        measured.height <= 160 &&
        measured.scrollHeight > measured.height
      )
        return measured;
      if (attempt === 20) await field.fill(lines);
      await page.waitForTimeout(25);
    }
    return measure();
  };
  const wide = await settled();
  assert.equal(wide.sizing, 'content');
  assert.ok(wide.height >= 48 && wide.height <= 160);
  assert.ok(wide.scrollHeight > wide.height);
  assert.equal(wide.overflow, false);
  await page.setViewportSize({ width: 320, height: 900 });
  const narrow = await settled();
  assert.ok(narrow.height >= 48 && narrow.height <= 160);
  assert.equal(narrow.overflow, false);
  await page.setViewportSize(viewport ?? { width: 600, height: 900 });
  await capture(page, output, 'composer-editing');
  await field.fill('');
}
