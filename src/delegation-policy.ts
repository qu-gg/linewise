import { z } from 'zod';

const label = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => !/[\p{Cc}\p{Cf}]/u.test(value) && !value.includes('${'));

const text = z
  .string()
  .min(1)
  .max(64 * 1024)
  .refine((value) => !value.includes('\0') && !value.includes('${'));

const outputSchema = z.unknown().refine((value) => {
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined || Buffer.byteLength(serialized) <= 64 * 1024;
  } catch {
    return false;
  }
});

const taskItem = z
  .object({
    name: label.optional(),
    agent: label.optional(),
    // Batch-capable models sometimes add an inert empty context to a single task.
    context: z.literal('').optional(),
    task: text.optional(),
    steps: z.array(text).min(1).max(16).optional(),
    solutionSpace: text,
    tools: z
      .array(z.enum(['read', 'grep', 'glob']))
      .min(1)
      .max(3)
      .optional(),
    isolated: z.boolean().optional(),
    effort: label.optional(),
    model: label.optional(),
    outputSchema: outputSchema.optional(),
    schemaMode: z.enum(['permissive', 'strict']).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if ((value.task === undefined) === (value.steps === undefined)) {
      context.addIssue({
        code: 'custom',
        message: 'Provide exactly one of task or steps.',
        path: ['task'],
      });
    }
  });

const batch = z
  .object({
    context: text,
    tasks: z.array(taskItem).min(1).max(8),
  })
  .strict();

export const delegationRequest = z.union([batch, taskItem]);

export type DelegationRequest = z.infer<typeof delegationRequest>;

export const childToolNames = ['read', 'write', 'grep', 'glob', 'edit'] as const;
