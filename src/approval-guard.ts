import { checkedPath, checkedReadPath } from './file-policy.js';
import type { GuardContext, GuardEvent } from './guard-reasons.js';
import { memoryReadRequest } from './memory-read.js';
import { shellPermission } from './shell-policy.js';

const approvalModes = new Set(['always-ask', 'always-ask-cached', 'write', 'yolo']);
const maximumRememberedInputs = 512;

export interface RememberedInput {
  toolName: string;
  key: string | undefined;
}

export class ApprovalTracker {
  private readonly entries = new Map<string, RememberedInput>();

  remember(id: string | undefined, toolName: string, input: Record<string, unknown>): void {
    if (!id) return;
    if (this.entries.size >= maximumRememberedInputs) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(id, { toolName, key: authorizationKey(toolName, input) });
  }

  take(id: string | undefined): RememberedInput | undefined {
    if (!id) return undefined;
    const remembered = this.entries.get(id);
    this.entries.delete(id);
    return remembered;
  }
}

function approvalModeReason(context: GuardContext): string | undefined {
  if (typeof context.getApprovalMode !== 'function')
    return 'OMP approval mode is unavailable; tool execution is blocked.';
  const mode = context.getApprovalMode();
  if (typeof mode !== 'string' || !approvalModes.has(mode))
    return 'OMP reported an unsupported approval mode.';
  if (context.agent?.kind !== 'sub' && mode === 'yolo')
    return 'OMP reported YOLO approval mode for the parent session; tool execution is blocked.';
  return undefined;
}

function authorizationKey(toolName: string, input: Record<string, unknown>): string | undefined {
  if (toolName === 'bash') return shellPermission(input);
  if (toolName === 'edit')
    return typeof input.input === 'string' ? `edit:${input.input}` : undefined;
  if (toolName === 'read' || toolName === 'write')
    return typeof input.path === 'string' ? `path:${input.path}` : undefined;
  if (toolName === 'retain' || toolName === 'memory_edit' || toolName === 'task')
    return JSON.stringify(input);
  return undefined;
}

export function inputChangedReason(
  remembered: RememberedInput | undefined,
  event: GuardEvent,
): string | undefined {
  if (!remembered) return undefined;
  if (
    remembered.toolName !== event.toolName ||
    remembered.key !== authorizationKey(event.toolName, event.input)
  )
    return 'Tool input changed after validation and approval.';
  return undefined;
}

export async function finalApprovalReason(
  event: GuardEvent,
  context: GuardContext,
  parentReason: (event: GuardEvent) => string | undefined,
  childReason: (event: GuardEvent, cwd: string) => Promise<string | undefined>,
): Promise<string | undefined> {
  const mode = approvalModeReason(context);
  if (mode) return mode;
  if (context.agent?.kind === 'sub') return childReason(event, context.cwd);
  const reason = parentReason(event);
  if (reason) return reason;
  if (event.toolName === 'read' && !memoryReadRequest(event.input.path)) {
    try {
      await checkedReadPath(event.input.path as string, context.cwd);
    } catch (error) {
      return (error as Error).message;
    }
  }
  if (event.toolName === 'write') {
    try {
      await checkedPath(event.input.path as string, context.cwd);
    } catch (error) {
      return (error as Error).message;
    }
  }
  return undefined;
}
