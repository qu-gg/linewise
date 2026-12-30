import { browserReason } from './browser-policy.js';
import { codeActionRequest } from './code-action-policy.js';
import { delegationRequestReason } from './delegation-policy.js';
import { editorRequest } from './editor-policy.js';
import { pathReason, readTarget } from './file-policy.js';
import { fetchRequest } from './fetch-policy.js';
import { memoryReadRequest } from './memory-read.js';
import { memoryEditInput, memoryRetainInput } from './memory-write-policy.js';
import { notebookRequest } from './notebook-policy.js';
import { questionRequest } from './question-policy.js';
import { renameRequest } from './rename-policy.js';
import { shellReason } from './shell-guard.js';
import { taskRequest } from './task-policy.js';

export interface GuardEvent {
  toolCallId?: string;
  toolName: string;
  input: Record<string, unknown>;
}

export type GuardContext = {
  cwd: string;
  getApprovalMode?: () => string;
  agent?: {
    kind: 'main' | 'sub';
    id?: string;
    name?: string;
    parentId?: string;
    depth?: number;
  };
  sessionManager?: { getSessionId(): string; getSessionFile?(): string | undefined };
};

export type GuardDecision = { block: true; reason: string } | { input: Record<string, unknown> };

export function guardReason(
  event: GuardEvent,
  allowedTools: readonly string[],
): string | undefined {
  if (!allowedTools.includes(event.toolName))
    return 'This tool is disabled until its mutation routes are verified.';
  const validators: Record<string, (input: Record<string, unknown>) => string | undefined> = {
    notebook_edit: (input) =>
      notebookRequest.safeParse(input).success
        ? undefined
        : 'Invalid bounded notebook cell edit request.',
    editor: editorReason,
    ask: questionReason,
    browser: browserReason,
    bash: shellReason,
    edit: editReason,
    retain: (input) =>
      memoryRetainInput.safeParse(input).success
        ? undefined
        : 'Invalid bounded memory write request.',
    memory_edit: (input) =>
      memoryEditInput.safeParse(input).success
        ? undefined
        : 'Invalid bounded memory write request.',
    rename: (input) =>
      renameRequest.safeParse(input).success ? undefined : 'Invalid bounded symbol rename request.',
    task: (input) => {
      const reason = delegationRequestReason(input);
      return reason ? `Invalid delegated read-only task request: ${reason}` : undefined;
    },
    workspace_task: (input) =>
      taskRequest.safeParse(input).success ? undefined : 'Invalid named workspace task request.',
    fetch: (input) =>
      fetchRequest.safeParse(input).success ? undefined : 'Invalid bounded web URL request.',
    code_action: (input) =>
      codeActionRequest.safeParse(input).success
        ? undefined
        : 'Invalid bounded code action request.',
  };
  const validate = validators[event.toolName];
  if (validate) return validate(event.input);
  if (event.toolName === 'read') return readReason(event.input.path);
  if (event.toolName !== 'write') return;
  const reason = pathReason(event.input.path);
  if (reason) return reason;
  if (typeof event.input.content !== 'string') {
    return 'Non-text writes are disabled in this feasibility build.';
  }
}

function editorReason(input: Record<string, unknown>): string | undefined {
  if (!editorRequest.safeParse(input).success) return 'Invalid read-only editor request.';
}

function questionReason(input: Record<string, unknown>): string | undefined {
  if (!questionRequest.safeParse(input).success) return 'Invalid bounded question request.';
}

function readReason(target: unknown): string | undefined {
  try {
    if (memoryReadRequest(target) === undefined) readTarget(target);
  } catch (error) {
    return (error as Error).message;
  }
}

export function editReason(input: Record<string, unknown>): string | undefined {
  if (typeof input.input !== 'string' || !input.input.trim() || input.input.length > 128 * 1024)
    return 'A bounded native edit input is required.';
}
