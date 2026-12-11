import type { Mutation, MutationOrigin } from './mutations.js';

type ShellMutation = Extract<Mutation, { op: 'shell' }>;

function shellDisplayInput(request: ShellMutation['request']): unknown {
  if (typeof request.command === 'string' && request.command) return { command: request.command };
  return {
    ...(request.action ? { action: request.action } : {}),
    ...('jobId' in request ? { jobId: request.jobId } : {}),
    ...('waitMs' in request && request.waitMs !== undefined ? { waitMs: request.waitMs } : {}),
    ...('runtime' in request && request.runtime !== undefined ? { runtime: request.runtime } : {}),
  };
}

function displayInput(mutation: Extract<Mutation, { request: unknown }>): unknown {
  if (mutation.op === 'shell') return shellDisplayInput(mutation.request);
  if (mutation.op === 'notebook_edit')
    return { path: mutation.request.path, cell: mutation.request.cell };
  return mutation.request;
}

export function emitToolInput(
  turnId: string | undefined,
  published: Set<string>,
  toolCallId: string | undefined,
  mutation: Extract<Mutation, { request: unknown }>,
  origin: MutationOrigin | undefined,
  emit: (turnId: string, toolCallId: string, input: unknown) => void,
): void {
  if (!turnId || !toolCallId || origin?.agent === 'sub' || published.has(toolCallId)) return;
  if (published.size >= 512) return;
  published.add(toolCallId);
  emit(turnId, toolCallId, displayInput(mutation));
}
