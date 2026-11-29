import { randomUUID } from 'node:crypto';
import type { ApprovalDecision, FileGrant } from './review-types.js';

export interface ApprovalPrompt {
  kind: 'command' | 'file';
  title: string;
  summary: string;
  details: string;
  notice: string;
  cwd?: string;
  destination?: string;
  configurable?: boolean;
  grants?: readonly FileGrant[];
  tempRoot?: string;
}

export interface PendingApproval extends ApprovalPrompt {
  id: string;
}

export type RequestApproval = (
  prompt: ApprovalPrompt,
  signal: AbortSignal,
  valid: () => boolean,
) => Promise<boolean>;

export type RequestApprovalDecision = (
  prompt: ApprovalPrompt,
  signal: AbortSignal,
  valid: () => boolean,
) => Promise<ApprovalDecision>;

interface Pending {
  prompt: PendingApproval;
  signal: AbortSignal;
  valid(): boolean;
  finish(decision: ApprovalDecision): void;
}

function requestedDecision(decision: ApprovalDecision | boolean): ApprovalDecision {
  if (decision === true) return 'allow';
  if (decision === false) return 'skip';
  return decision;
}

type SelectedDecision = Exclude<ApprovalDecision, 'skip'>;

function selectedDecision(requested: SelectedDecision, grant?: FileGrant): SelectedDecision {
  return requested === 'allow' ? (grant ?? 'allow') : requested;
}

function offeredDecision(prompt: PendingApproval, selected: SelectedDecision): boolean {
  return selected === 'allow' || prompt.grants?.includes(selected) === true;
}

function current(signal: AbortSignal, valid: () => boolean): boolean {
  try {
    return !signal.aborted && valid();
  } catch {
    return false;
  }
}

export class Approvals {
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly changed: () => void) {}

  request(prompt: ApprovalPrompt, signal: AbortSignal, valid: () => boolean): Promise<boolean> {
    return this.requestDecision(prompt, signal, valid).then((decision) => decision === 'allow');
  }

  requestDecision(
    prompt: ApprovalPrompt,
    signal: AbortSignal,
    valid: () => boolean,
  ): Promise<ApprovalDecision> {
    if (!current(signal, valid) || this.pending.size >= 8) return Promise.resolve('skip');
    const captured = { ...structuredClone(prompt), id: randomUUID() };
    const { promise, resolve } = Promise.withResolvers<ApprovalDecision>();
    const abort = () => finish('skip');
    const finish = (decision: ApprovalDecision) => {
      if (!this.pending.delete(captured.id)) return;
      signal.removeEventListener('abort', abort);
      resolve(decision);
      this.changed();
    };
    this.pending.set(captured.id, { prompt: captured, signal, valid, finish });
    signal.addEventListener('abort', abort, { once: true });
    this.changed();
    if (signal.aborted) abort();
    return promise;
  }

  snapshot(): { approval: PendingApproval | undefined; approvalCount: number } {
    const first = [...this.pending.values()][0];
    return { approval: structuredClone(first?.prompt), approvalCount: this.pending.size };
  }

  decide(id: string, decision: ApprovalDecision | boolean, grant?: FileGrant): void {
    const first = [...this.pending.values()][0];
    if (first?.prompt.id !== id) return;
    const requested = requestedDecision(decision);
    if (!current(first.signal, first.valid) || requested === 'skip') {
      first.finish('skip');
      return;
    }
    const selected = selectedDecision(requested, grant);
    first.finish(offeredDecision(first.prompt, selected) ? selected : 'skip');
  }

  cancel(): void {
    for (const entry of [...this.pending.values()]) entry.finish('skip');
  }
}
