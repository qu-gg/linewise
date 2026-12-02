export async function approvalFrame(page, selector = '.approval-card') {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      try {
        if (await frame.locator(selector).first().isVisible()) return frame;
      } catch {
        // Webview frames detach while the workbench replaces them; keep polling.
      }
    }
    await page.waitForTimeout(50);
  }
  throw new Error('Production approval card was not visible in the workbench');
}
