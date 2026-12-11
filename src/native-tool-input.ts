import type { Mutation, MutationOrigin } from './mutations.js';

function displayInput(mutation: Extract<Mutation, { request: unknown }>): unknown {
  if (mutation.op === 'shell') return { command: mutation.request.command };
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
