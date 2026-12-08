import { z } from 'zod';

export const memoryCommand = 'vs-omp-memory';

const memoryId = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_.:-]+$/, 'Memory ids use letters, digits, dot, colon, underscore or dash.');
const sessionId = z.string().min(1).max(128);

export const memoryRequestSchema = z.discriminatedUnion('action', [
  z.object({ id: z.uuid(), sessionId, action: z.literal('status') }).strict(),
  z
    .object({
      id: z.uuid(),
      sessionId,
      action: z.literal('search'),
      query: z.string().trim().min(1).max(512),
      limit: z.number().int().min(1).max(50).optional(),
    })
    .strict(),
  z.object({ id: z.uuid(), sessionId, action: z.literal('inspect'), memoryId }).strict(),
  z.object({ id: z.uuid(), sessionId, action: z.literal('local') }).strict(),
  z.object({ id: z.uuid(), sessionId, action: z.literal('forget'), memoryId }).strict(),
  z
    .object({
      id: z.uuid(),
      sessionId,
      action: z.literal('invalidate'),
      memoryId,
      replacementId: memoryId.optional(),
    })
    .strict(),
]);

export const memoryStatusSchema = z
  .object({
    backend: z.string().min(1).max(32),
    active: z.boolean(),
    writable: z.boolean(),
    searchable: z.boolean(),
    scope: z.string().max(64).optional(),
    workingCount: z.number().int().nonnegative().optional(),
    episodicCount: z.number().int().nonnegative().optional(),
    lastMemory: z.string().max(64).optional(),
    message: z.string().max(1024).optional(),
  })
  .strict();

export const memoryItemSchema = z
  .object({
    id: memoryId,
    content: z.string().max(1024 * 1024),
    source: z.string().max(128).optional(),
    timestamp: z.string().max(64).optional(),
    score: z.number().optional(),
    importance: z.number().optional(),
    veracity: z.string().max(32).optional(),
    memoryType: z.string().max(32).optional(),
    sessionId: z.string().max(128).optional(),
    bank: z.string().max(128).optional(),
    store: z.enum(['working', 'episodic', 'fact']).optional(),
  })
  .strict();

export const memoryFileSchema = z
  .object({
    name: z.string().min(1).max(256),
    bytes: z.number().int().nonnegative(),
    content: z.string().max(256 * 1024),
  })
  .strict();

export const memoryMutationSchema = z
  .object({
    status: z.enum(['deleted', 'invalidated', 'not_found', 'not_editable']),
    bank: z.string().max(128).optional(),
    store: z.string().max(16).optional(),
  })
  .strict();

const memorySuccessSchema = z.discriminatedUnion('kind', [
  z
    .object({
      id: z.uuid(),
      ok: z.literal(true),
      kind: z.literal('status'),
      status: memoryStatusSchema,
    })
    .strict(),
  z
    .object({
      id: z.uuid(),
      ok: z.literal(true),
      kind: z.literal('search'),
      items: z.array(memoryItemSchema).max(50),
    })
    .strict(),
  z
    .object({
      id: z.uuid(),
      ok: z.literal(true),
      kind: z.literal('inspect'),
      item: memoryItemSchema,
    })
    .strict(),
  z
    .object({
      id: z.uuid(),
      ok: z.literal(true),
      kind: z.literal('local'),
      files: z.array(memoryFileSchema).max(50),
    })
    .strict(),
  z
    .object({
      id: z.uuid(),
      ok: z.literal(true),
      kind: z.literal('mutation'),
      mutation: memoryMutationSchema,
    })
    .strict(),
]);

const memoryFailureSchema = z
  .object({ id: z.uuid(), ok: z.literal(false), error: z.string().min(1).max(2048) })
  .strict();

export const memoryResponseSchema = z.union([memorySuccessSchema, memoryFailureSchema]);

export type MemoryRequest = z.infer<typeof memoryRequestSchema>;
export type MemoryResponse = z.infer<typeof memoryResponseSchema>;
export type MemorySuccess = Extract<MemoryResponse, { ok: true }>;
export type MemoryStatus = z.infer<typeof memoryStatusSchema>;
export type MemoryItem = z.infer<typeof memoryItemSchema>;
export type MemoryFile = z.infer<typeof memoryFileSchema>;
export type MemoryMutation = z.infer<typeof memoryMutationSchema>;
