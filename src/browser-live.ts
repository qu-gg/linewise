import { z } from 'zod';

const revision = z.number().int().nonnegative();
const coordinate = z.number().finite().min(-1_000_000).max(1_000_000);
const viewportWidth = z.number().int().min(320).max(1920);
const viewportHeight = z.number().int().min(240).max(1440);

export const browserUserAction = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('click'),
      pageId: z.uuid(),
      revision,
      x: coordinate,
      y: coordinate,
    })
    .strict(),
  z
    .object({
      action: z.literal('scroll'),
      pageId: z.uuid(),
      revision,
      x: coordinate,
      y: coordinate,
      deltaX: z.number().finite().min(-10_000).max(10_000),
      deltaY: z.number().finite().min(-10_000).max(10_000),
    })
    .strict(),
  z
    .object({
      action: z.literal('key'),
      pageId: z.uuid(),
      revision,
      key: z.string().min(1).max(32),
      ctrlKey: z.boolean(),
      metaKey: z.boolean(),
      altKey: z.boolean(),
      shiftKey: z.boolean(),
    })
    .strict(),
  z
    .object({
      action: z.literal('text'),
      pageId: z.uuid(),
      revision,
      text: z.string().min(1).max(16_000),
    })
    .strict(),
  z
    .object({
      action: z.literal('drag'),
      pageId: z.uuid(),
      revision,
      x1: coordinate,
      y1: coordinate,
      x2: coordinate,
      y2: coordinate,
    })
    .strict(),
  z
    .object({
      action: z.literal('find'),
      pageId: z.uuid(),
      revision,
      query: z.string().max(256),
      direction: z.enum(['first', 'next', 'prev', 'stop']),
    })
    .strict(),
  z.object({ action: z.literal('back'), pageId: z.uuid(), revision }).strict(),
  z.object({ action: z.literal('forward'), pageId: z.uuid(), revision }).strict(),
  z.object({ action: z.literal('reload'), pageId: z.uuid(), revision }).strict(),
  z
    .object({
      action: z.literal('viewport'),
      pageId: z.uuid(),
      revision,
      width: viewportWidth,
      height: viewportHeight,
    })
    .strict(),
  z
    .object({ action: z.literal('pick'), pageId: z.uuid(), revision, x: coordinate, y: coordinate })
    .strict(),
]);

export type BrowserUserAction = z.infer<typeof browserUserAction>;

export interface BrowserFrame {
  pageId: string;
  url: string;
  title: string;
  data: string;
  mimeType: 'image/jpeg';
  width: number;
  height: number;
  revision: number;
  untrusted: true;
}

export interface BrowserPreview {
  pageId: string;
  url: string;
  selector: string;
  role?: string;
  label: string;
  tag: string;
  text: string;
  revision: number;
  untrusted: true;
}

export interface BrowserActionStatus {
  pageId?: string;
  action: string;
  phase: 'start' | 'end' | 'error';
  selector?: string;
  rect?: { x: number; y: number; width: number; height: number };
  message?: string;
}

export interface BrowserAccessibility {
  pageId: string;
  text: string;
  nodes: number;
  revision: number;
  untrusted: true;
}

export interface BrowserFindResult {
  pageId: string;
  query: string;
  direction: 'first' | 'next' | 'prev' | 'stop';
  revision: number;
  untrusted: true;
}
export type BrowserFrameListener = (frame: BrowserFrame) => void | Promise<void>;
export type BrowserActionListener = (status: BrowserActionStatus) => void;
