import { z } from 'zod';

const memoryContent = z.string().max(128 * 1024);
const memoryContext = z.string().max(4096);
const memoryId = z.string().min(1).max(256);
const memoryScope = z.enum(['project', 'global']);

const retainItems = z
  .array(
    z
      .object({
        content: memoryContent,
        context: memoryContext.optional(),
        scope: memoryScope.optional(),
      })
      .strict(),
  )
  .min(1)
  .max(16);

const editFields = {
  op: z.enum(['update', 'forget', 'invalidate']),
  id: memoryId,
  content: memoryContent.optional(),
  importance: z.number().finite().optional(),
  replacement_id: memoryId.optional(),
};

const validEdit = (value: { op: string; content?: string; importance?: number }) =>
  value.op !== 'update' || value.content !== undefined || value.importance !== undefined;
const editMessage = 'Memory update requires replacement content or importance.';

export const memoryRetainInput = z.object({ items: retainItems }).strict();
export const memoryEditInput = z.object(editFields).strict().refine(validEdit, editMessage);

export const memoryRetainWrite = z
  .object({ tool: z.literal('retain'), items: retainItems })
  .strict();
export const memoryEditWrite = z
  .object({ tool: z.literal('memory_edit'), ...editFields })
  .strict()
  .refine(validEdit, editMessage);

export const memoryWriteRequest = z.union([memoryRetainWrite, memoryEditWrite]);

export type MemoryWriteRequest = z.infer<typeof memoryWriteRequest>;
