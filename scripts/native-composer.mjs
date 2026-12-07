import assert from 'node:assert/strict';
import { approvalFrame } from './native-dialogs.mjs';

export async function driveComposer(page, output, capture) {
  const viewport = page.viewportSize();
  const frame = await approvalFrame(page, '#prompt');
  const field = frame.locator('#prompt');
  const text = 'composer undo';
  await field.fill('');
  await field.click();
  await field.pressSequentially(text);
  await frame.locator('#context-toggle').click();
  await field.waitFor({ state: 'visible' });
  let value = await field.inputValue();
  let attempt = 0;
  while (value !== text && attempt++ < 20) {
    await page.waitForTimeout(25);
    value = await field.inputValue();
  }
  if (value !== text) {
    await field.fill('');
    await field.click();
    await field.pressSequentially(text);
  }
  assert.equal(await field.inputValue(), text);
  await frame.locator('[data-action="closeContext"]').click();
  let focused = await field.evaluate((element) => element.ownerDocument.activeElement === element);
  let wait = 0;
  while (!focused && wait++ < 40) {
    await field.focus();
    await page.waitForTimeout(25);
    focused = await field.evaluate((element) => element.ownerDocument.activeElement === element);
  }
  assert.ok(focused, 'Composer field did not receive focus.');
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
      if (measured.height >= 48 && measured.height <= 160) return measured;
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
