import { z } from 'zod';

const revision = z.number().int().nonnegative();
const coordinate = z.number().finite().min(-1_000_000).max(1_000_000);

export const browserViewMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready') }).strict(),
  z.object({ type: z.enum(['back', 'forward', 'reload']), revision }).strict(),
  z
    .object({
      type: z.literal('viewport'),
      revision,
      width: z.number().int().min(320).max(1920),
      height: z.number().int().min(240).max(1440),
    })
    .strict(),
  z.object({ type: z.literal('click'), revision, x: coordinate, y: coordinate }).strict(),
  z
    .object({
      type: z.literal('scroll'),
      revision,
      x: coordinate,
      y: coordinate,
      deltaX: z.number().finite().min(-10_000).max(10_000),
      deltaY: z.number().finite().min(-10_000).max(10_000),
    })
    .strict(),
  z
    .object({
      type: z.literal('key'),
      revision,
      key: z.string().min(1).max(32),
      ctrlKey: z.boolean(),
      metaKey: z.boolean(),
      altKey: z.boolean(),
      shiftKey: z.boolean(),
    })
    .strict(),
  z.object({ type: z.literal('pick'), revision, x: coordinate, y: coordinate }).strict(),
  z.object({ type: z.literal('addToChat'), token: z.uuid() }).strict(),
  z.object({ type: z.literal('frameAck'), sequence: z.number().int().nonnegative() }).strict(),
]);

export type BrowserViewMessage = z.infer<typeof browserViewMessage>;
