import type { Page } from 'playwright-core';
import type { BrowserFrame, BrowserFrameListener } from './browser-live.js';

export async function startPageFrames(
  page: Page,
  pageId: string,
  describe: { url: () => string; title: () => Promise<string> },
  listener: BrowserFrameListener,
  onStop: () => void,
): Promise<() => Promise<void>> {
  const cdp = await page.context().newCDPSession(page);
  let stopped = false;
  let pending = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await cdp.send('Page.stopScreencast').catch(() => {});
    await cdp.detach().catch(() => {});
    onStop();
  };
  cdp.on('Page.screencastFrame', (event) => {
    const frame = event as {
      data: string;
      sessionId: number;
      metadata?: {
        deviceWidth?: number;
        deviceHeight?: number;
        pageScaleFactor?: number;
      };
    };
    if (stopped || pending || frame.data.length > 700_000) {
      void cdp.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => {});
      return;
    }
    pending = true;
    void (async () => {
      try {
        const scale = frame.metadata?.pageScaleFactor || 1;
        const viewport = page.viewportSize();
        const result: BrowserFrame = {
          pageId,
          url: describe.url(),
          title: await describe.title(),
          data: frame.data,
          mimeType: 'image/jpeg',
          width: Math.max(
            1,
            Math.round((frame.metadata?.deviceWidth || viewport?.width || 1100) / scale),
          ),
          height: Math.max(
            1,
            Math.round((frame.metadata?.deviceHeight || viewport?.height || 800) / scale),
          ),
          revision: 0,
          untrusted: true,
        };
        await listener(result);
      } finally {
        pending = false;
        await cdp.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => {});
      }
    })().catch(() => {});
  });
  try {
    const viewport = page.viewportSize();
    const width = viewport?.width ?? 1100;
    await cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: width > 1400 ? 45 : width > 1000 ? 55 : 65,
      maxWidth: Math.min(1600, width),
      maxHeight: Math.min(1200, viewport?.height ?? 800),
      everyNthFrame: 1,
    });
  } catch (error) {
    await stop();
    throw error;
  }
  return stop;
}
