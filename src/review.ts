import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  PathGuard,
  assertNotControlPath,
  canonicalFsPath,
  canonicalTempRoot,
  isInsideRoot,
} from './path-guard.js';
import { hunkIdentities, resolveHunk, reviewHunks } from './review-hunks.js';
import type {
  Approval,
  Change,
  FileApproval,
  OwnedFileApproval,
  Image,
  Provenance,
  ReviewJournalOptions,
  SessionGrantsPolicy,
  TextFiles,
} from './review-types.js';
import {
  appliedText,
  applyRecoveredHunk,
  createChange,
  decideMoveGrant,
  decideReadGrant,
  decideWriteGrant,
  editedProposal,
  editableProposal,
  images,
  knownMoveImage,
  priorChange as reconcilePriorChange,
  rebaseChange,
  suggestionText,
  touchChange,
} from './review-types.js';
export { PathGuard } from './path-guard.js';
export type {
  Approval,
  ApprovalDecision,
  Change,
  FileApproval,
  FileOperation,
  TextFiles,
} from './review-types.js';

export class ReviewJournal {
  private changes: Change[];
  private queue: Promise<unknown> = Promise.resolve();
  private readonly decideFile: FileApproval;
  private readonly decideFor: OwnedFileApproval;
  private readonly legacyGrants?: SessionGrantsPolicy;
  private readonly grantsFor: (sessionId: string) => SessionGrantsPolicy | undefined;
  private readonly tempRoot: () => string | undefined;

  constructor(
    private readonly files: TextFiles,
    private readonly guard: PathGuard,
    private readonly approve: Approval,
    private readonly persist: (changes: readonly Change[]) => Promise<void>,
    initial: readonly Change[] = [],
    options: ReviewJournalOptions | FileApproval = {},
    grants?: SessionGrantsPolicy,
  ) {
    this.changes = structuredClone(initial) as Change[];
    const settings: ReviewJournalOptions =
      typeof options === 'function' ? { decide: options, grants } : options;
    const decide =
      settings.decide ??
      (async (operation, signal) => ((await this.approve(operation, signal)) ? 'allow' : 'skip'));
    this.decideFile = decide;
    this.decideFor =
      settings.decideFor ?? ((_sessionId, operation, signal) => decide(operation, signal));
    this.grantsFor = settings.grantsFor ?? (() => settings.grants);
    this.legacyGrants = settings.grants;
    this.tempRoot = () => settings.tempRoot ?? canonicalTempRoot();
  }

  /** The canonical temp root enforcement uses; prompts must display the same one. */
  tempWriteRoot(): string | undefined {
    return this.tempRoot();
  }

  revision(sessionId?: string): string {
    return this.changes
      .filter((change) => !sessionId || change.sessionId === sessionId)
      .map((change) => `${change.id}:${change.revision ?? change.updatedAt}:${change.state}`)
      .join('|');
  }
  list(sessionId?: string): Change[] {
    return this.changes
      .filter((change) => !sessionId || change.sessionId === sessionId)
      .map((change) => structuredClone(change));
  }

  async read(
    target: string,
    signal?: AbortSignal,
    approvedPath?: string,
    sessionId?: string,
  ): Promise<string> {
    const content = await this.inspect(target, signal, approvedPath, sessionId);
    if (content === null) throw new Error('File does not exist.');
    return content;
  }

  async authorizeRead(
    target: string,
    signal?: AbortSignal,
    approvedPath?: string,
    sessionId?: string,
  ): Promise<string> {
    const approved = await this.guard.authorizeRead(
      target,
      (path) => this.allowRead(path, signal, sessionId),
      signal,
      approvedPath,
    );
    assertNotControlPath(approved);
    return approved;
  }

  private allowRead(target: string, signal?: AbortSignal, sessionId?: string): Promise<boolean> {
    assertNotControlPath(target);
    const grants = sessionId ? this.grantsFor(sessionId) : this.legacyGrants;
    const decide: FileApproval = sessionId
      ? (operation, currentSignal) => this.decideFor(sessionId, operation, currentSignal)
      : this.decideFile;
    return decideReadGrant(grants, decide, target, signal);
  }

  async inspect(
    target: string,
    signal?: AbortSignal,
    approved?: string,
    sessionId?: string,
  ): Promise<string | null> {
    return this.files.read(await this.authorizeRead(target, signal, approved, sessionId));
  }

  write(
    sessionId: string,
    target: string,
    content: string,
    signal?: AbortSignal,
    expected?: string | null,
    provenance?: Provenance,
  ): Promise<void> {
    return this.setContent(sessionId, target, content, signal, expected, provenance);
  }

  delete(
    sessionId: string,
    target: string,
    signal?: AbortSignal,
    expected?: string,
    provenance?: Provenance,
  ): Promise<void> {
    return this.setContent(sessionId, target, null, signal, expected, provenance);
  }

  private setContent(
    sessionId: string,
    target: string,
    content: string | null,
    signal?: AbortSignal,
    expected?: string | null,
    provenance?: Provenance,
  ): Promise<void> {
    return this.serial(async () => {
      signal?.throwIfAborted();
      if (content !== null) this.checkText(content);
      const { path: approved, previous } = await this.authorizeWrite(
        target,
        content,
        signal,
        sessionId,
      );
      if (expected !== undefined && expected !== previous)
        throw new Error('Native edit preimage is stale.');
      if (content === null) {
        if (previous === null) throw new Error('Cannot delete a missing file.');
        await this.files.preflightDelete?.(approved);
      }
      const change = await this.prepareChange(sessionId, approved, previous, content, provenance);
      await this.commit(change, [{ path: approved, before: previous, after: content }], signal);
    });
  }

  move(
    sessionId: string,
    source: string,
    destination: string,
    signal?: AbortSignal,
    edit?: { before: string; after: string },
    provenance?: Provenance,
  ): Promise<void> {
    return this.serial(async () => {
      signal?.throwIfAborted();
      const { from, to, previous, content } = await this.movePreimages(source, destination, edit);
      if (
        (!from.inside || !to.inside) &&
        !(await decideMoveGrant(
          this.grantsFor(sessionId),
          (operation, currentSignal) => this.decideFor(sessionId, operation, currentSignal),
          from.path,
          to.path,
          previous,
          content,
          this.tempRoot(),
          signal,
        ))
      )
        throw new Error('Outside-workspace move was not approved.');
      signal?.throwIfAborted();
      await this.revalidate(source, from.path);
      await this.revalidate(destination, to.path);
      const change = await this.prepareChange(
        sessionId,
        from.path,
        previous,
        null,
        provenance,
        true,
      );
      change.destination = { path: to.path, before: null, after: content };
      change.intermediate = previous;
      change.incomplete = true;
      await this.commit(
        change,
        [change.destination, { path: from.path, before: previous, after: null }],
        signal,
      );
    });
  }

  private async movePreimages(
    source: string,
    destination: string,
    edit?: { before: string; after: string },
  ) {
    const from = await this.guard.resolve(source);
    const to = await this.guard.resolve(destination);
    assertNotControlPath(from.path);
    assertNotControlPath(to.path);
    this.noAlias(source, from.path);
    this.noAlias(destination, to.path);
    if (from.path === to.path) throw new Error('Move source and destination must differ.');
    const previous = await this.files.read(from.path);
    if (previous === null) throw new Error('Cannot move a missing file.');
    if (edit && edit.before !== previous) throw new Error('Native edit preimage is stale.');
    const content = edit?.after ?? previous;
    this.checkText(previous);
    this.checkText(content);
    await this.files.preflightDelete?.(from.path);
    if ((await this.files.read(to.path)) !== null)
      throw new Error('Move destination already exists.');
    if (this.changes.some((change) => images(change).some((image) => image.path === to.path)))
      throw new Error('Resolve the destination in its owning session before moving.');
    return { from, to, previous, content };
  }

  private async commit(change: Change, expected: Image[], signal?: AbortSignal): Promise<void> {
    for (const image of expected)
      if ((await this.files.read(image.path)) !== image.before)
        throw new Error('File changed while approval was pending.');
    this.changes = [...this.changes.filter((candidate) => candidate.id !== change.id), change];
    await this.persist(this.list());
    if (change.destination && this.files.move) {
      signal?.throwIfAborted();
      for (const image of expected) await this.revalidate(image.path, image.path);
      await this.files.move(
        change.path,
        change.destination.path,
        change.intermediate!,
        change.destination.after,
      );
      for (const image of expected) await this.verifyImage(change, image);
    } else await this.applyImages(change, expected, signal);
    change.state = 'pending';
    if (!change.destination) {
      change.applied = change.after;
      change.suggestion = change.after;
    }
    if (change.destination) change.incomplete = false;
    touchChange(change);
    if (images(change).every((image) => image.before === image.after))
      this.changes = this.changes.filter((candidate) => candidate.id !== change.id);
    await this.persist(this.list());
  }

  private async applyImages(
    change: Change,
    expected: Image[],
    signal?: AbortSignal,
  ): Promise<void> {
    for (const image of expected) {
      signal?.throwIfAborted();
      await this.revalidate(image.path, image.path);
      await this.files.replace(image.path, image.before, image.after);
      await this.verifyImage(change, image);
    }
  }

  private async verifyImage(change: Change, image: Image): Promise<void> {
    if ((await this.files.read(image.path)) !== image.after)
      await this.conflict(
        change,
        'Save participants changed the file; inspect the conflict before continuing.',
      );
  }

  keep(id: string, text?: string): Promise<void> {
    return this.serial(async () => {
      const change = this.find(id);
      if (text !== undefined) await this.setProposal(change, text);
      if (!change.destination && change.after !== null) {
        const applied = appliedText(change);
        if (applied === null) throw new Error('Review proposal is unavailable.');
        const current = await this.files.read(change.path);
        if (current !== applied)
          await this.conflict(change, 'Cannot keep: the file has newer user or external changes.');
        if (change.after !== applied) {
          this.checkText(change.after);
          await this.files.replace(change.path, applied, change.after);
          if ((await this.files.read(change.path)) !== change.after)
            await this.conflict(change, 'Keeping the proposal changed the file unexpectedly.');
          change.applied = change.after;
        }
      }
      this.changes = this.changes.filter((candidate) => candidate.id !== change.id);
      await this.persist(this.list());
    });
  }

  updateProposal(id: string, text: string): Promise<void> {
    return this.serial(async () => {
      const change = this.find(id);
      await this.setProposal(change, text);
      await this.persist(this.list());
    });
  }

  resetProposal(id: string): Promise<void> {
    return this.serial(async () => {
      const change = this.find(id);
      if (!editableProposal(change)) {
        throw new Error('This change does not support editable proposals.');
      }
      const applied = appliedText(change);
      if (applied === null) throw new Error('Review proposal is unavailable.');
      const current = await this.files.read(change.path);
      if (current !== applied)
        await this.conflict(change, 'Cannot reset: the file has newer user or external changes.');
      if (change.after === applied) return;
      change.applied = applied;
      change.suggestion = applied;
      change.after = applied;
      touchChange(change);
      await this.persist(this.list());
    });
  }

  private async setProposal(change: Change, text: string): Promise<void> {
    if (!editableProposal(change)) {
      throw new Error('This change does not support editable proposals.');
    }
    if (text === change.after) return;
    this.checkText(text);
    const applied = appliedText(change);
    if (applied === null) throw new Error('Review proposal is unavailable.');
    const current = await this.files.read(change.path);
    if (current !== applied)
      await this.conflict(change, 'Cannot edit: the file has newer user or external changes.');
    change.applied = applied;
    change.suggestion = suggestionText(change);
    change.after = text;
    touchChange(change);
  }

  resolveHunk(id: string, hunkId: string, action: 'keep' | 'discard'): Promise<void> {
    return this.serial(async () => {
      const change = this.find(id);
      if (editedProposal(change)) {
        throw new Error('Reset to suggestion before resolving individual hunks.');
      }
      const applied = appliedText(change);
      if (applied === null) throw new Error('Review hunk is unavailable.');
      const resolved = resolveHunk(change, hunkId, action);
      await this.revalidate(change.path, change.path);
      if ((await this.files.read(change.path)) !== applied)
        await this.conflict(change, 'Cannot resolve hunk: newer user or external changes.');
      change.hunkIntent = resolved;
      change.state = 'applying';
      await this.persist(this.list());
      if (action === 'discard') await this.files.replace(change.path, applied, resolved.after);
      await this.verifyImage(change, {
        path: change.path,
        before: applied,
        after: resolved.after,
      });
      Object.assign(change, resolved);
      delete change.hunkIntent;
      change.state = 'pending';
      change.applied = resolved.after;
      change.suggestion = resolved.after;
      if (change.before === change.after)
        this.changes = this.changes.filter((candidate) => candidate.id !== id);
      await this.persist(this.list());
    });
  }

  refresh(): Promise<void> {
    return this.serial(async () => {
      let updated = false;
      for (const change of [...this.changes]) {
        const previous = change.after;
        const state = await this.recoveredState(change);
        if (state === null) {
          this.changes = this.changes.filter((candidate) => candidate.id !== change.id);
          updated = true;
        } else {
          if (change.state !== state) {
            change.state = state;
            updated = true;
          }
          if (change.after !== previous) updated = true;
        }
      }
      if (updated) await this.persist(this.list());
    });
  }

  discard(id: string): Promise<void> {
    return this.serial(async () => {
      const change = this.find(id);
      if (change.destination) return this.discardMove(change);
      await this.revalidate(change.path, change.path);
      const applied = appliedText(change);
      const current = await this.files.read(change.path);
      if (current !== change.before && current !== applied)
        await this.conflict(change, 'Cannot discard: the file has newer user or external changes.');
      if (current === applied) await this.files.replace(change.path, applied, change.before);
      this.changes = this.changes.filter((candidate) => candidate.id !== change.id);
      await this.persist(this.list());
    });
  }

  async invalidateRemovedRoots(roots: readonly string[]): Promise<void> {
    return this.serial(async () => {
      const removed = await Promise.all(
        roots.map((root) => canonicalFsPath(root).catch(() => path.resolve(root))),
      );
      let changed = false;
      for (const change of this.changes) {
        if (
          images(change).some((image) => removed.some((root) => isInsideRoot(root, image.path)))
        ) {
          change.state = 'conflict';
          changed = true;
        }
      }
      if (changed) await this.persist(this.list());
    });
  }

  private async discardMove(change: Change): Promise<void> {
    const expected: { image: Image; current: string | null }[] = [];
    for (const image of images(change).reverse()) {
      await this.revalidate(image.path, image.path);
      const current = await this.files.read(image.path);
      if (!knownMoveImage(change, image, current))
        await this.conflict(change, 'Cannot discard: the move has newer user or external changes.');
      expected.push({ image, current });
    }
    change.resolving = true;
    await this.persist(this.list());
    await this.restoreMove(change, expected);
    this.changes = this.changes.filter((candidate) => candidate.id !== change.id);
    await this.persist(this.list());
  }

  private async restoreMove(
    change: Change,
    expected: { image: Image; current: string | null }[],
  ): Promise<void> {
    if (
      this.files.move &&
      change.before !== null &&
      expected[0]!.current === null &&
      expected[1]!.current !== null
    ) {
      await this.files.move(
        change.destination!.path,
        change.path,
        expected[1]!.current!,
        change.before,
      );
      for (const { image } of expected)
        if ((await this.files.read(image.path)) !== image.before)
          throw new Error('Restoration changed the file; both move records remain available.');
      return;
    }
    for (const { image, current } of expected) {
      await this.revalidate(image.path, image.path);
      if (current !== image.before) await this.files.replace(image.path, current, image.before);
      if ((await this.files.read(image.path)) !== image.before)
        throw new Error('Restoration changed the file; both move records remain available.');
    }
  }

  private find(id: string): Change {
    const change = this.changes.find((candidate) => candidate.id === id);
    if (!change) throw new Error('Unknown or already resolved change.');
    assertNotControlPath(change.path);
    if (change.destination) assertNotControlPath(change.destination.path);
    return change;
  }

  private async authorizeWrite(
    target: string,
    content: string | null,
    signal?: AbortSignal,
    sessionId?: string,
  ): Promise<{ path: string; previous: string | null }> {
    const scope = await this.guard.resolve(target);
    assertNotControlPath(scope.path);
    if (content === null) this.noAlias(target, scope.path);
    const previous = await this.files.read(scope.path);
    if (previous !== null) this.checkText(previous);
    if (
      !scope.inside &&
      !(await decideWriteGrant(
        sessionId ? this.grantsFor(sessionId) : this.legacyGrants,
        sessionId
          ? (operation, currentSignal) => this.decideFor(sessionId, operation, currentSignal)
          : this.decideFile,
        {
          kind: content === null ? 'delete' : 'write',
          path: scope.path,
          before: previous,
          after: content,
        },
        scope.path,
        this.tempRoot(),
        signal,
      ))
    ) {
      throw new Error('Outside-workspace write was not approved.');
    }
    signal?.throwIfAborted();
    await this.revalidate(target, scope.path);
    if ((await this.files.read(scope.path)) !== previous)
      throw new Error('File changed while approval was pending.');
    return { path: scope.path, previous };
  }

  private async prepareChange(
    sessionId: string,
    target: string,
    previous: string | null,
    content: string | null,
    provenance?: Provenance,
    moving = false,
  ): Promise<Change> {
    const prior = await reconcilePriorChange(this.changes, sessionId, target, previous, (changes) =>
      this.persist(changes),
    );
    const change = createChange(
      prior,
      randomUUID(),
      sessionId,
      target,
      previous,
      content,
      provenance,
      moving,
    );
    change.hunkIds = hunkIdentities(change, prior ? reviewHunks(prior) : []);
    return change;
  }

  private rebaseExternal(change: Change, current: string | null): void {
    const previousHunks = reviewHunks(change);
    rebaseChange(change, current);
    change.hunkIds = hunkIdentities({ ...change, state: 'pending' }, previousHunks);
  }

  private async recoveredState(change: Change): Promise<Change['state'] | null> {
    try {
      if (change.destination) {
        return await this.recoveredMoveState(change);
      }
      const current = await this.files.read(change.path);
      if (change.hunkIntent && change.state !== 'conflict') {
        return applyRecoveredHunk(change, current);
      }
      if (change.state === 'applying' && current === change.before) return null;
      const applied = appliedText(change);
      if (current === applied) {
        change.applied = applied;
        change.suggestion ??= change.after;
        if (change.state === 'conflict') return 'conflict';
        return change.before === change.after ? null : 'pending';
      }
      if (current === null || change.after === null) return 'conflict';
      this.checkText(current);
      this.rebaseExternal(change, current);
      return change.before === current ? null : 'pending';
    } catch (error) {
      if (operationalFailure(error)) throw error;
      return 'conflict';
    }
  }

  private async recoveredMoveState(change: Change): Promise<Change['state'] | null> {
    const values = await Promise.all(
      images(change).map(async (image) => ({ image, current: await this.files.read(image.path) })),
    );
    if (
      values.every(({ image, current }) => current === image.before) &&
      (change.state === 'applying' || change.resolving)
    )
      return null;
    return values.every(({ image, current }) => current === image.after) &&
      !change.resolving &&
      change.state !== 'conflict'
      ? 'pending'
      : 'conflict';
  }

  private async revalidate(requested: string, expected: string): Promise<void> {
    if ((await this.guard.resolve(requested)).path !== expected)
      throw new Error('Target path changed during the operation.');
  }

  private noAlias(requested: string, resolved: string): void {
    if (path.resolve(requested) !== resolved)
      throw new Error('Destructive symbolic-link aliases are not supported.');
  }

  private checkText(content: string): void {
    if (content.includes('\0') || Buffer.byteLength(content, 'utf8') > 1024 * 1024) {
      throw new Error('Binary or oversized text changes are not supported.');
    }
  }

  private async conflict(change: Change, message: string): Promise<never> {
    change.state = 'conflict';
    await this.persist(this.list());
    throw new Error(message);
  }

  private serial(action: () => Promise<void>): Promise<void> {
    const next = this.queue.then(action);
    this.queue = next.catch(() => {});
    return next;
  }
}

function operationalFailure(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return ['EACCES', 'EPERM', 'ENOSPC', 'EIO', 'EROFS'].includes(code ?? '');
}
