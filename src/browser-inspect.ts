import type { Page } from 'playwright-core';
import type { BrowserAccessibility, BrowserFindResult } from './browser-live.js';

export async function pageSelection(page: Page): Promise<string> {
  return page
    .evaluate(() => window.getSelection()?.toString() ?? '')
    .then((value) => String(value).slice(0, 16_000));
}

export async function pageAccessibility(page: Page, pageId: string): Promise<BrowserAccessibility> {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { nodes } = (await cdp.send('Accessibility.getFullAXTree')) as {
      nodes?: Array<{
        ignored?: boolean;
        role?: { value?: unknown };
        name?: { value?: unknown };
      }>;
    };
    const lines = (nodes ?? [])
      .filter((node) => !node.ignored)
      .flatMap((node) => {
        const role = typeof node.role?.value === 'string' ? node.role.value : '';
        const name = typeof node.name?.value === 'string' ? node.name.value.trim() : '';
        if (!role && !name) return [];
        return [name ? `${role}: ${name}` : role];
      })
      .slice(0, 200);
    return {
      pageId,
      text: lines.join('\n').slice(0, 12_000),
      nodes: lines.length,
      revision: 0,
      untrusted: true,
    };
  } finally {
    await cdp.detach().catch(() => {});
  }
}

export async function findInPage(
  page: Page,
  input: Extract<import('./browser-live.js').BrowserUserAction, { action: 'find' }>,
): Promise<BrowserFindResult> {
  const cdp = await page.context().newCDPSession(page);
  try {
    if (input.direction === 'stop') await cdp.send('FindInPage.stop');
    else if (input.direction === 'first')
      await cdp.send('FindInPage.findFirst', { query: input.query });
    else if (input.direction === 'next') await cdp.send('FindInPage.findNext');
    else await cdp.send('FindInPage.findPrev');
  } catch {
    await page.evaluate(
      ({ query, direction }) => {
        if (!query && direction !== 'stop') return;
        if (direction === 'stop') {
          window.getSelection()?.removeAllRanges();
          return;
        }
        const find = (window as unknown as { find?: (...args: unknown[]) => boolean }).find;
        find?.(query, false, direction === 'prev', true, false, false, false);
      },
      { query: input.query, direction: input.direction },
    );
  } finally {
    await cdp.detach().catch(() => {});
  }
  return {
    pageId: input.pageId,
    query: input.query,
    direction: input.direction,
    revision: input.revision,
    untrusted: true,
  };
}
