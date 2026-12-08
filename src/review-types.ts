import { createHash } from 'node:crypto';
import path from 'node:path';
import { diffLines } from 'diff';

export type FileGrant = 'read-session' | 'temp-write-session' | 'write-session';
export type CommandGrant = 'commands-session';
export type BrowserGrant = 'browser-session';
export type ApprovalGrant = FileGrant | CommandGrant | BrowserGrant;

export type WriteGrant = 'temp' | 'all';

/** Host-owned session grants consumed by the review journal and command policy. */
export interface SessionGrantsPolicy {
  readAllowed(): boolean;
  grantRead(): void;
  writeAllowed(canonicalPath: string, tempRoot?: string): boolean;
  grantWrite(grant: WriteGrant, tempRoot?: string): void;
  commandsAllowed(): boolean;
  grantCommands(): void;
  browserAllowed(): boolean;
  grantBrowser(): void;
  revokeBrowser(): void;
}

export interface TextFiles {
  read(target: string): Promise<string | null>;
  replace(target: string, expected: string | null, content: string | null): Promise<void>;
  preflightDelete?(target: string): Promise<void>;
  move?(source: string, destination: string, expected: string, content: string): Promise<void>;
}

export type OwnedFileApproval = (
  sessionId: string,
  operation: FileOperation,
  signal?: AbortSignal,
) => Promise<ApprovalDecision>;

export interface ReviewJournalOptions {
  /** Session-independent policy used by legacy callers. */
  grants?: SessionGrantsPolicy;
  /** Per-owning-session policy. Takes precedence over `grants`. */
  grantsFor?: (sessionId: string) => SessionGrantsPolicy | undefined;
  /** Legacy owner-independent approval callback. */
  decide?: FileApproval;
  /** Owner-aware approval callback. Takes precedence over `decide`. */
  decideFor?: OwnedFileApproval;
  tempRoot?: string;
}

export function cleanAbsolute(value: string): boolean {
  return path.isAbsolute(value) && !value.includes('\0') && !value.split(/[\\/]/).includes('..');
}

/** True when `target` is `root` itself or a descendant on a path boundary. */
export function insidePath(root: string, target: string): boolean {
  if (!cleanAbsolute(root) || !cleanAbsolute(target)) return false;
  const relative = path.relative(root, target);
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}

export type ApprovalDecision = 'allow' | 'skip' | ApprovalGrant;

export interface FileOperation {
  kind: 'read' | 'write' | 'delete' | 'move';
  path: string;
  before?: string | null;
  after?: string | null;
  destination?: string;
}

export type Approval = (operation: FileOperation, signal?: AbortSignal) => Promise<boolean>;

export type FileApproval = (
  operation: FileOperation,
  signal?: AbortSignal,
) => Promise<ApprovalDecision>;

export interface Provenance {
  turnId?: string;
  toolCallId?: string;
  tool?: 'write' | 'edit' | 'rename' | 'code_action' | 'notebook_edit';
  child?: { sessionId: string };
}

export interface ReviewOperation extends Provenance {
  kind: 'create' | 'edit' | 'delete' | 'rename';
  at: number;
  added?: number;
  removed?: number;
}

export interface Change {
  id: string;
  sessionId: string;
  path: string;
  before: string | null;
  after: string | null;
  applied?: string | null;
  suggestion?: string | null;
  state: 'applying' | 'pending' | 'conflict';
  updatedAt: number;
  revision?: number;
  destination?: { path: string; before: null; after: string };
  intermediate?: string | null;
  resolving?: boolean;
  incomplete?: boolean;
  hunkIds?: { id: string; signature: string }[];
  hunkIntent?: { before: string; after: string; hunkIds: { id: string; signature: string }[] };
  operations?: ReviewOperation[];
}

export function appliedText(change: Change): string | null {
  if (change.destination) return change.destination.after;
  return change.applied !== undefined ? change.applied : change.after;
}
function digest(value: string | null | undefined): string {
  return createHash('sha256')
    .update(value ?? '')
    .digest('hex')
    .slice(0, 16);
}

export function changeCacheKey(change: Change): string {
  if (change.revision !== undefined) return `${change.id}:r${change.revision}:${change.state}`;
  return `${change.id}:u${change.updatedAt}:${change.state}:${digest(change.before)}:${digest(
    change.after,
  )}:${digest(change.destination?.after)}`;
}

export function touchChange(change: Change): void {
  change.revision = (change.revision ?? 0) + 1;
  change.updatedAt = Date.now();
}

export function suggestionText(change: Change): string | null {
  if (change.destination) return change.destination.after;
  return change.suggestion !== undefined ? change.suggestion : appliedText(change);
}

export function editedProposal(change: Change): boolean {
  return !change.destination && change.after !== null && change.after !== appliedText(change);
}

export function editableProposal(change: Change): boolean {
  return change.state === 'pending' && !change.destination && change.after !== null;
}

export function images(change: Change): Pick<Change, 'path' | 'before' | 'after'>[] {
  return change.destination ? [change.destination, change] : [change];
}

export function changeKind(
  before: string | null,
  after: string | null,
  moving = false,
): ReviewOperation['kind'] {
  if (moving) return 'rename';
  if (before === null) return 'create';
  return after === null ? 'delete' : 'edit';
}

export function lineStats(before: string | null, after: string | null) {
  const parts = diffLines(before ?? '', after ?? '');
  return {
    added: parts.filter((part) => part.added).reduce((sum, part) => sum + (part.count ?? 0), 0),
    removed: parts.filter((part) => part.removed).reduce((sum, part) => sum + (part.count ?? 0), 0),
  };
}

export function operationHistory(
  prior: Change | undefined,
  before: string | null,
  after: string | null,
  provenance?: Provenance,
  moving = false,
): ReviewOperation[] {
  return [
    ...(prior?.operations ?? []),
    {
      ...provenance,
      kind: changeKind(before, after, moving),
      at: Date.now(),
      ...lineStats(before, after),
    },
  ].slice(-256);
}

export type PriorAction = 'reuse' | 'drop' | 'rebase';

export function reconcilePrior(prior: Change, previous: string | null): PriorAction {
  if (prior.after === previous) return 'reuse';
  if (previous === prior.before) return 'drop';
  return 'rebase';
}

function findPrior(changes: Change[], sessionId: string, target: string): Change | undefined {
  return changes.find(
    (change) =>
      images(change).some((image) => image.path === target) && change.sessionId === sessionId,
  );
}

function assertPrior(
  changes: Change[],
  prior: Change | undefined,
  sessionId: string,
  target: string,
): void {
  if (prior?.destination) throw new Error('Resolve the paired move before editing either path.');
  if (
    changes.some(
      (change) =>
        images(change).some((image) => image.path === target) && change.sessionId !== sessionId,
    )
  ) {
    throw new Error(
      'Resolve this file in its owning session before editing it from another session.',
    );
  }
  if (prior?.hunkIntent) throw new Error('Recover the interrupted hunk operation before editing.');
}

async function dropPrior(
  changes: Change[],
  prior: Change,
  persist: (changes: readonly Change[]) => Promise<void>,
): Promise<void> {
  const index = changes.findIndex((change) => change.id === prior.id);
  if (index >= 0) changes.splice(index, 1);
  await persist(changes);
}

async function rebasePrior(
  prior: Change,
  previous: string | null,
  persist: (changes: readonly Change[]) => Promise<void>,
): Promise<Change> {
  prior.after = previous;
  prior.applied = previous;
  prior.suggestion = previous;
  prior.state = 'pending';
  touchChange(prior);
  await persist([prior]);
  return prior;
}

async function reusePrior(
  prior: Change,
  persist: (changes: readonly Change[]) => Promise<void>,
): Promise<Change> {
  if (prior.state === 'conflict') {
    prior.state = 'pending';
    await persist([prior]);
  }
  return prior;
}

export async function priorChange(
  changes: Change[],
  sessionId: string,
  target: string,
  previous: string | null,
  persist: (changes: readonly Change[]) => Promise<void>,
): Promise<Change | undefined> {
  const prior = findPrior(changes, sessionId, target);
  assertPrior(changes, prior, sessionId, target);
  if (!prior) return undefined;
  const action = reconcilePrior(prior, previous);
  if (action === 'drop') {
    await dropPrior(changes, prior, persist);
    return undefined;
  }
  if (action === 'rebase') return rebasePrior(prior, previous, persist);
  return reusePrior(prior, persist);
}

export type Image = Pick<Change, 'path' | 'before' | 'after'>;

/** Build the journal record for a staged write, delete or move. */
export function createChange(
  prior: Change | undefined,
  id: string,
  sessionId: string,
  target: string,
  previous: string | null,
  content: string | null,
  provenance?: Provenance,
  moving = false,
): Change {
  return {
    id: prior?.id ?? id,
    sessionId,
    path: target,
    before: prior ? prior.before : previous,
    after: content,
    applied: content,
    suggestion: content,
    state: 'applying',
    updatedAt: Date.now(),
    revision: prior ? (prior.revision ?? 0) + 1 : 0,
    operations: operationHistory(prior, previous, content, provenance, moving),
  };
}

export function rebaseChange(change: Change, current: string | null): void {
  change.after = current;
  change.applied = current;
  change.suggestion = current;
  touchChange(change);
  change.state = 'pending';
}

export function applyRecoveredHunk(change: Change, current: string | null): Change['state'] | null {
  if (current === change.hunkIntent!.after) {
    Object.assign(change, change.hunkIntent);
    change.applied = change.hunkIntent!.after;
    change.suggestion = change.hunkIntent!.after;
  } else if (current !== change.after) return 'conflict';
  delete change.hunkIntent;
  touchChange(change);
  return change.before === change.after ? null : 'pending';
}

export function knownMoveImage(change: Change, image: Image, current: string | null): boolean {
  if (current === image.after) return true;
  if (!change.incomplete && !change.resolving) return false;
  return (
    current === image.before ||
    current === change.intermediate ||
    !!(change.resolving && image.path === change.path && current === change.destination!.after)
  );
}

/** Apply an outside-workspace read decision, recording any session grant. */
export async function decideReadGrant(
  policy: SessionGrantsPolicy | undefined,
  decide: FileApproval,
  target: string,
  signal?: AbortSignal,
): Promise<boolean> {
  if (policy?.readAllowed()) return true;
  const decision = await decide({ kind: 'read', path: target }, signal);
  signal?.throwIfAborted();
  if (decision === 'read-session') {
    policy?.grantRead();
    return true;
  }
  return decision === 'allow';
}

function tempGrantEligible(
  decision: ApprovalDecision,
  targets: readonly string[],
  tempRoot: string | undefined,
): boolean {
  if (decision !== 'temp-write-session' || tempRoot === undefined) return false;
  return targets.every((target) => insidePath(tempRoot, target));
}

function applyWriteDecision(
  policy: SessionGrantsPolicy | undefined,
  decision: ApprovalDecision,
  targets: readonly string[],
  tempRoot: string | undefined,
): boolean {
  if (decision === 'allow') return true;
  if (decision === 'write-session') {
    policy?.grantWrite('all');
    return true;
  }
  if (!tempGrantEligible(decision, targets, tempRoot)) return false;
  policy?.grantWrite('temp', tempRoot);
  return true;
}

/** Apply an outside-workspace write/delete decision, recording any session grant. */
export async function decideWriteGrant(
  policy: SessionGrantsPolicy | undefined,
  decide: FileApproval,
  operation: FileOperation,
  canonicalPath: string,
  tempRoot: string | undefined,
  signal?: AbortSignal,
): Promise<boolean> {
  if (policy?.writeAllowed(canonicalPath, tempRoot)) return true;
  const decision = await decide(operation, signal);
  signal?.throwIfAborted();
  return applyWriteDecision(policy, decision, [canonicalPath], tempRoot);
}

/** Apply an outside-workspace move decision, requiring both paths in one temp root. */
export async function decideMoveGrant(
  policy: SessionGrantsPolicy | undefined,
  decide: FileApproval,
  source: string,
  destination: string,
  before: string,
  after: string,
  tempRoot: string | undefined,
  signal?: AbortSignal,
): Promise<boolean> {
  if (policy?.writeAllowed(source, tempRoot) && policy?.writeAllowed(destination, tempRoot))
    return true;
  const decision = await decide({ kind: 'move', path: source, destination, before, after }, signal);
  signal?.throwIfAborted();
  return applyWriteDecision(policy, decision, [source, destination], tempRoot);
}
