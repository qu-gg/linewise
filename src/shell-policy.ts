import { z } from 'zod';
import { shellInput } from './terminal-policy.js';

const controlBase = z
  .object({
    ...shellInput.shape,
    command: shellInput.shape.command.optional(),
    runtime: z.enum(['shell', 'node']).optional(),
  })
  .strict();

export const shellRequest = z.union([
  shellInput.extend({
    action: z.literal('run').optional(),
    runtime: z.enum(['shell', 'node']).optional(),
  }),
  shellInput.extend({
    action: z.literal('start'),
    runtime: z.enum(['shell', 'node']).optional(),
    waitMs: z.number().int().min(0).max(10000).optional(),
  }),
  controlBase.extend({
    action: z.enum(['output', 'stop']),
    jobId: z.uuid(),
    waitMs: z.number().int().min(0).max(10000).optional(),
  }),
  controlBase.extend({
    action: z.enum(['wait', 'reveal', 'takeover']),
    jobId: z.uuid(),
  }),
]);

export type ShellRequest = z.infer<typeof shellRequest>;

/**
 * The provider schema is flattened because model APIs reject root unions, so
 * control calls can still carry run-only fields such as `command` or `cwd`.
 * Ignore those fields before dispatch instead of rejecting an otherwise valid
 * owned job operation.
 */
export function executableShellRequest(input: unknown): ShellRequest {
  const parsed = shellRequest.parse(input);
  if (!('jobId' in parsed)) return parsed;
  const { action, jobId, i } = parsed;
  return {
    action,
    jobId,
    ...('waitMs' in parsed && parsed.waitMs !== undefined ? { waitMs: parsed.waitMs } : {}),
    ...(i === undefined ? {} : { i }),
  };
}

export function shellPermission(input: unknown): string | undefined {
  const parsed = shellRequest.safeParse(input);
  if (!parsed.success) return;
  const { i: _intent, ...request } = executableShellRequest(parsed.data);
  if (
    'command' in request &&
    !request.action &&
    !request.runtime &&
    !request.pty &&
    !request.visibility
  )
    return JSON.stringify({ command: request.command });
  return JSON.stringify(request);
}
