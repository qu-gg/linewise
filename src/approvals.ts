import { randomUUID } from 'node:crypto';
import type { ApprovalDecision, ApprovalGrant } from './review-types.js';

export interface ApprovalPrompt {
  kind: 'command' | 'file' | 'memory';
  title: string;
  summary: string;
  details: string;
  notice: string;
  cwd?: string;
  destination?: string;
  configurable?: boolean;
  grants?: readonly ApprovalGrant[];
  tempRoot?: string;
}

export interface PendingApproval extends ApprovalPrompt {
  id: string;
}

export type RequestApproval = (
  prompt: ApprovalPrompt,
  signal: AbortSignal,
  valid: () => boolean,
) => Promise<boolean | ApprovalDecision>;

export type RequestApprovalDecision = (
  prompt: ApprovalPrompt,
  signal: AbortSignal,
  valid: () => boolean,
) => Promise<ApprovalDecision>;

interface Pending {
  owner: string;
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

function selectedDecision(requested: SelectedDecision, grant?: ApprovalGrant): SelectedDecision {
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

  request(
    prompt: ApprovalPrompt,
    signal: AbortSignal,
    valid: () => boolean,
    owner = 'new',
  ): Promise<boolean> {
    return this.requestDecision(prompt, signal, valid, owner).then(
      (decision) => decision === 'allow',
    );
  }

  requestDecision(
    prompt: ApprovalPrompt,
    signal: AbortSignal,
    valid: () => boolean,
    owner = 'new',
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
    this.pending.set(captured.id, { owner, prompt: captured, signal, valid, finish });
    signal.addEventListener('abort', abort, { once: true });
    this.changed();
    if (signal.aborted) abort();
    return promise;
  }

  snapshot(owner = 'new'): { approval: PendingApproval | undefined; approvalCount: number } {
    const owned = [...this.pending.values()].filter((entry) => entry.owner === owner);
    const first = owned[0];
    return { approval: structuredClone(first?.prompt), approvalCount: owned.length };
  }

  count(owner = 'new'): number {
    return [...this.pending.values()].filter((entry) => entry.owner === owner).length;
  }

  decide(
    id: string,
    decision: ApprovalDecision | boolean,
    grant?: ApprovalGrant,
    owner = 'new',
  ): void {
    const first = [...this.pending.values()].find(
      (entry) => entry.owner === owner && entry.prompt.id === id,
    );
    if (!first) return;
    const requested = requestedDecision(decision);
    if (!current(first.signal, first.valid) || requested === 'skip') {
      first.finish('skip');
      return;
    }
    const selected = selectedDecision(requested, grant);
    first.finish(offeredDecision(first.prompt, selected) ? selected : 'skip');
  }

  cancel(owner?: string): void {
    for (const entry of [...this.pending.values()])
      if (owner === undefined || entry.owner === owner) entry.finish('skip');
  }
}
