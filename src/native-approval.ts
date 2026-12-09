import path from 'node:path';
import { exchangeMutations, stagePermit } from './mutations.js';
import { shellPermission } from './shell-policy.js';
import { memoryEditInput, memoryRetainInput } from './memory-write-policy.js';
import type { MemoryWriteRequest } from './memory-write-policy.js';

export interface NativeApprovalEvent {
  toolName: string;
  input: Record<string, unknown>;
  toolCallId?: string;
}

type Blocked = { block: true; reason: string } | undefined;

export async function stageShell(event: NativeApprovalEvent): Promise<Blocked> {
  try {
    const root = process.env.VS_OMP_ARTIFACTS_ROOT;
    if (!root || !event.toolCallId) throw new Error('Shell scope is unavailable.');
    await stagePermit(
      path.join(root, 'mutations'),
      event.toolCallId,
      shellPermission(event.input)!,
    );
  } catch {
    return { block: true, reason: 'Shell routing authorization failed in the active host prompt.' };
  }
}

export async function authorizeMemory(event: NativeApprovalEvent): Promise<Blocked> {
  let request: MemoryWriteRequest;
  if (event.toolName === 'retain') {
    const parsed = memoryRetainInput.safeParse(event.input);
    if (!parsed.success) return { block: true, reason: 'Invalid bounded memory write request.' };
    request = { tool: 'retain', items: parsed.data.items };
  } else {
    const parsed = memoryEditInput.safeParse(event.input);
    if (!parsed.success) return { block: true, reason: 'Invalid bounded memory write request.' };
    request = { tool: 'memory_edit', ...parsed.data };
  }
  try {
    const root = process.env.VS_OMP_ARTIFACTS_ROOT;
    if (!root) throw new Error('Memory approval scope is unavailable.');
    await exchangeMutations(
      path.join(root, 'mutations'),
      [{ op: 'memory', request }],
      undefined,
      event.toolCallId,
    );
  } catch (error) {
    const reason =
      error instanceof Error && error.message ? error.message : 'Memory write was not approved.';
    return { block: true, reason };
  }
}
