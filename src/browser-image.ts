import type { Page } from 'playwright-core';
import { MAX_IMAGE_BYTES } from './attachment-policy.js';

const AGENT_IMAGE_BYTES = MAX_IMAGE_BYTES;
const VIEW_IMAGE_BYTES = 8 * 1024 * 1024;

export async function agentScreenshot(page: Page): Promise<string> {
  const image = await page.screenshot({ type: 'png', fullPage: false, animations: 'disabled' });
  if (image.length > AGENT_IMAGE_BYTES)
    throw new Error('Screenshot exceeds 20 MiB; use a smaller viewport.');
  return image.toString('base64');
}

export interface BrowserViewImage {
  data: string;
  mimeType: 'image/jpeg';
}

export async function viewImage(page: Page): Promise<BrowserViewImage> {
  let image = await page.screenshot({
    type: 'jpeg',
    quality: 60,
    fullPage: false,
    animations: 'disabled',
  });
  if (image.length > VIEW_IMAGE_BYTES)
    image = await page.screenshot({
      type: 'jpeg',
      quality: 35,
      fullPage: false,
      animations: 'disabled',
    });
  if (image.length > VIEW_IMAGE_BYTES)
    throw new Error('The live view snapshot exceeds 8 MiB; reduce the viewport.');
  return { data: image.toString('base64'), mimeType: 'image/jpeg' };
}
