import { z } from 'zod';

export const MIN_BROWSER_TIMEOUT_MS = 100;
export const MAX_BROWSER_TIMEOUT_MS = 120_000;
export const DEFAULT_BROWSER_INTERACTION_TIMEOUT_MS = 5_000;
export const DEFAULT_BROWSER_NAVIGATION_TIMEOUT_MS = 30_000;

const pageId = z.uuid();
const selector = z.string().min(1).max(1024);
const timeoutMs = z
  .number()
  .int()
  .min(MIN_BROWSER_TIMEOUT_MS)
  .max(MAX_BROWSER_TIMEOUT_MS)
  .optional();
const address = z
  .string()
  .max(4096)
  .refine((value) => {
    try {
      const url = new URL(value);
      return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
    } catch {
      return false;
    }
  }, 'Use an HTTP(S) URL without embedded credentials.');

export const browserRequest = z.discriminatedUnion('action', [
  z.object({ action: z.literal('pages') }).strict(),
  z.object({ action: z.literal('show'), pageId: pageId.optional() }).strict(),
  z.object({ action: z.literal('open'), url: address, timeoutMs }).strict(),
  z.object({ action: z.literal('navigate'), pageId, url: address, timeoutMs }).strict(),
  z.object({ action: z.literal('read'), pageId }).strict(),
  z.object({ action: z.literal('console'), pageId }).strict(),
  z.object({ action: z.literal('screenshot'), pageId }).strict(),
  z.object({ action: z.literal('close'), pageId }).strict(),
  z.object({ action: z.enum(['back', 'forward', 'reload']), pageId, timeoutMs }).strict(),
  z.object({ action: z.enum(['click', 'hover']), pageId, selector, timeoutMs }).strict(),
  z
    .object({ action: z.literal('fill'), pageId, selector, text: z.string().max(8000), timeoutMs })
    .strict(),
  z
    .object({
      action: z.literal('press'),
      pageId,
      selector: selector.optional(),
      key: z.enum(['Enter', 'Tab', 'Escape', 'ArrowDown', 'ArrowUp', 'Space']),
      timeoutMs,
    })
    .strict(),
  z
    .object({
      action: z.literal('select'),
      pageId,
      selector,
      values: z.array(z.string().max(200)).min(1).max(16),
      timeoutMs,
    })
    .strict(),
  z
    .object({
      action: z.literal('viewport'),
      pageId,
      width: z.number().int().min(320).max(2560),
      height: z.number().int().min(240).max(1600),
    })
    .strict(),
]);

export type BrowserRequest = z.infer<typeof browserRequest>;
export type BrowserPageRequest = Exclude<BrowserRequest, { action: 'show' }>;

export function browserReason(input: unknown): string | undefined {
  return browserRequest.safeParse(input).success
    ? undefined
    : 'Unsupported or unbounded owned-browser request.';
}
