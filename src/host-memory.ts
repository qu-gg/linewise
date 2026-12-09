import type { RequestApproval } from './approvals.js';
import { memoryApproval } from './approval-prompts.js';
import type { MemoryPresentation } from './memory-status.js';
import type { MemoryWriteRequest } from './memory-write-policy.js';
import type { PermissionMode } from './terminal-policy.js';

/** Gate one native memory write on host consent; the caller executes only after this resolves. */
export async function approveMemoryWrite(
  request: MemoryWriteRequest,
  memory: MemoryPresentation | undefined,
  permissions: PermissionMode,
  requestApproval: RequestApproval,
  signal: AbortSignal,
  valid: () => boolean,
): Promise<string> {
  if (permissions === 'yolo') {
    signal.throwIfAborted();
    if (!valid()) throw new Error('Memory write was not approved.');
    return 'approved';
  }
  const approved = await requestApproval(memoryApproval(request, memory), signal, valid);
  signal.throwIfAborted();
  if (approved !== true && approved !== 'allow') throw new Error('Memory write was not approved.');
  return 'approved';
}
