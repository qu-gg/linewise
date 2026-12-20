import { createHash } from 'node:crypto';
import { rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { protections } from './session-protection.js';
import { inspectStorage, planSessionRemoval } from './storage.js';
import {
  assertKnownOwnership,
  directoryBytes,
  readArtifact,
  removeArtifacts,
  retentionPolicy,
  scanArtifacts,
  writePrivateExport,
} from './storage-files.js';
import { statePayloadDirectory, type SavedSession, type StateStore } from './state.js';

export interface StoragePolicy {
  maximumStateBytes: number;
  maximumStorageBytes: number;
  archivedRetentionDays: number;
  autoEvictArchived: boolean;
  graceMs: number;
  nativeSessionBytes?: number;
}

export const defaultStoragePolicy: StoragePolicy = {
  maximumStateBytes: retentionPolicy.maximumStateBytes,
  maximumStorageBytes: retentionPolicy.maximumStorageBytes,
  archivedRetentionDays: retentionPolicy.archivedRetentionDays,
  autoEvictArchived: true,
  graceMs: retentionPolicy.archivePolicyGraceMs,
  nativeSessionBytes: retentionPolicy.maximumArtifactBytes,
};

function nativeSessionBytes(policy: StoragePolicy): number {
  return policy.nativeSessionBytes ?? retentionPolicy.maximumArtifactBytes;
}

function exportLimitBytes(policy: StoragePolicy): number {
  return Math.max(
    retentionPolicy.maximumExportBytes,
    nativeSessionBytes(policy) + 64 * 1024 * 1024,
  );
}

export function retentionCandidates(
  store: StateStore,
  now = Date.now(),
  liveIds: readonly string[] = [],
  policy: StoragePolicy = defaultStoragePolicy,
) {
  const inventory = inspectStorage(store.data, liveIds);
  let retainedBytes = store.persistedStateBytes || inventory.serializedStateBytes;
  const candidates: string[] = [];
  const eligible = inventory.sessions
    .filter((saved) => !saved.protectedBy.length && saved.lastActivityAt !== undefined)
    .sort((left, right) => left.lastActivityAt! - right.lastActivityAt!);
  for (const saved of eligible) {
    const turns = saved.turns;
    const expired = now - saved.lastActivityAt! >= retentionPolicy.inactiveDays * 86400000;
    if (
      expired ||
      retainedBytes > policy.maximumStateBytes ||
      turns > retentionPolicy.maximumSessionTurns ||
      saved.transcriptBytes > retentionPolicy.maximumTranscriptBytes
    ) {
      candidates.push(saved.id);
      retainedBytes -= saved.serializedBytes;
    }
  }
  return {
    candidates,
    retainedBytes,
    limits: {
      ...retentionPolicy,
      maximumStateBytes: policy.maximumStateBytes,
      maximumStorageBytes: policy.maximumStorageBytes,
      archivedRetentionDays: policy.archivedRetentionDays,
    },
  };
}

function revision(store: StateStore): string {
  return createHash('sha256').update(JSON.stringify(store.data)).digest('hex');
}

export class StorageMaintenance {
  private reconciling = false;

  constructor(
    readonly store: StateStore,
    private readonly live: () => readonly string[] = () => [],
    private readonly policy: StoragePolicy = defaultStoragePolicy,
  ) {}

  liveSessionIds(): readonly string[] {
    return this.live();
  }

  retentionPlan(now = Date.now()) {
    return retentionCandidates(this.store, now, this.live(), this.policy);
  }

  async footprint() {
    const state = await stat(path.join(this.store.directory, 'state.json'))
      .then((info) => info.size)
      .catch(() => 0);
    const [transcripts, attachments, payloads, artifacts] = await Promise.all([
      directoryBytes(path.join(this.store.directory, 'transcripts')),
      directoryBytes(path.join(this.store.directory, 'attachments')),
      directoryBytes(path.join(this.store.directory, statePayloadDirectory)),
      scanArtifacts(this.store),
    ]);
    const native = artifacts.reduce((sum, file) => sum + file.size, 0);
    return {
      state,
      transcripts,
      attachments,
      payloads,
      native,
      total: state + transcripts + attachments + payloads + native,
    };
  }

  async inspect() {
    const artifacts = await scanArtifacts(this.store);
    const live = this.live();
    const storage = inspectStorage(this.store.data, live);
    return {
      ...storage,
      serializedStateBytes: this.store.persistedStateBytes || storage.serializedStateBytes,
      footprint: await this.footprint(),
      nativeArtifactSizes: 'regular-jsonl-only',
      nativeArtifactBytes: artifacts.reduce((sum, file) => sum + file.size, 0),
      artifacts,
      retentionPlan: this.retentionPlan(),
    };
  }

  async reconcile(now = Date.now()): Promise<{ removed: string[]; total: number }> {
    if (this.reconciling) return { removed: [], total: 0 };
    this.reconciling = true;
    try {
      const footprint = await this.footprint();
      const ids = this.selectRemovals(now, footprint.total);
      if (!ids.length) return { removed: [], total: footprint.total };
      await this.remove(await this.planRemoval(ids));
      return { removed: ids, total: (await this.footprint()).total };
    } finally {
      this.reconciling = false;
    }
  }

  private selectRemovals(now: number, total: number): string[] {
    const started = this.store.data.archivePolicyStartedAt ?? now;
    if (now - started < this.policy.graceMs) return [];
    const archived = this.archiveQueue();
    const selected = new Set<string>();
    this.selectExpired(archived, selected, now, started);
    const projected = this.projectedBytes(archived, selected, total);
    this.selectOverCapacity(archived, selected, projected);
    return [...selected].slice(0, retentionPolicy.maximumRemovalFiles);
  }

  private archiveQueue(): SavedSession[] {
    const protectedIds = protections(this.store.data, this.live());
    return this.store.data.sessions
      .filter((saved) => saved.archivedAt !== undefined && !protectedIds.has(saved.id))
      .sort((left, right) => left.archivedAt! - right.archivedAt!);
  }

  private selectExpired(
    archived: readonly SavedSession[],
    selected: Set<string>,
    now: number,
    started: number,
  ): void {
    const ttl = this.policy.archivedRetentionDays * 86_400_000;
    if (ttl <= 0) return;
    for (const saved of archived) {
      if (now - Math.max(saved.archivedAt!, started) >= ttl) selected.add(saved.id);
    }
  }

  private projectedBytes(
    archived: readonly SavedSession[],
    selected: ReadonlySet<string>,
    total: number,
  ): number {
    let projected = total;
    for (const saved of archived) {
      if (selected.has(saved.id)) projected -= saved.transcript?.bytes ?? 0;
    }
    return projected;
  }

  private selectOverCapacity(
    archived: readonly SavedSession[],
    selected: Set<string>,
    projected: number,
  ): number {
    if (!this.policy.autoEvictArchived || projected <= this.policy.maximumStorageBytes)
      return projected;
    const target = this.policy.maximumStorageBytes * retentionPolicy.totalEvictionTarget;
    for (const saved of archived) {
      if (projected <= target) break;
      if (selected.has(saved.id)) continue;
      selected.add(saved.id);
      projected -= saved.transcript?.bytes ?? 0;
    }
    return projected;
  }

  async planRemoval(ids: readonly string[]) {
    if (ids.length > retentionPolicy.maximumRemovalFiles)
      throw new Error('Select at most 128 sessions per removal.');
    const selected = planSessionRemoval(this.store.data, ids, this.live());
    const artifacts = await scanArtifacts(this.store);
    const removed = new Set(ids);
    const removable = artifacts.filter(
      (file) => file.owners.length > 0 && file.owners.every((id) => removed.has(id)),
    );
    if (removable.length > retentionPolicy.maximumRemovalFiles)
      throw new Error('Select fewer sessions; native cleanup is limited to 128 artifacts.');
    return {
      ids: [...ids],
      revision: revision(this.store),
      labels: selected.map((saved) => saved.label),
      artifacts: removable,
      transcripts: selected.flatMap((saved) => (saved.transcript ? [saved.transcript.file] : [])),
    };
  }

  async remove(plan: Awaited<ReturnType<StorageMaintenance['planRemoval']>>) {
    await this.store.updateSessions((data) => {
      if (revision(this.store) !== plan.revision)
        throw new Error('Storage changed; select sessions again.');
      planSessionRemoval(data, plan.ids);
      const selected = new Set(plan.ids);
      return data.sessions.filter((saved) => !selected.has(saved.id));
    });
    for (const file of plan.transcripts)
      await rm(path.join(this.store.directory, 'transcripts', file), { force: true });
    try {
      return {
        removedSessions: plan.ids,
        removedArtifacts: await removeArtifacts(this.store, plan.artifacts),
      };
    } catch (error) {
      throw new Error(
        'Sessions were removed, but some native artifacts remain. Inspect storage and retry orphan cleanup.',
        { cause: error },
      );
    }
  }

  async orphans(now = Date.now()) {
    assertKnownOwnership(this.store);
    const inventory = inspectStorage(this.store.data);
    if (
      inventory.missingSessionIds.length ||
      this.store.data.sessions.some((saved) => saved.historyTransition)
    )
      throw new Error(
        'Resolve incomplete storage references and history recovery before orphan cleanup.',
      );
    return (await scanArtifacts(this.store))
      .filter(
        (file) =>
          !file.owners.length && now - file.modifiedAt >= retentionPolicy.inactiveDays * 86400000,
      )
      .slice(0, retentionPolicy.maximumRemovalFiles);
  }

  async cleanupOrphans(selected: Awaited<ReturnType<StorageMaintenance['orphans']>>) {
    const eligible = new Set((await this.orphans()).map((file) => file.name));
    if (selected.some((file) => !eligible.has(file.name)))
      throw new Error('Orphan eligibility changed.');
    return removeArtifacts(this.store, selected);
  }

  async exportSession(id: string, destination: string): Promise<void> {
    const selected = this.store.data.sessions.find((saved) => saved.id === id);
    if (!selected) throw new Error('The selected session no longer exists.');
    await this.store.hydrate(selected);
    const before = revision(this.store);
    const files = (await scanArtifacts(this.store)).filter((file) => file.owners.includes(id));
    const review = this.store.data.changes.filter((change) => change.sessionId === id);
    const limit = exportLimitBytes(this.policy);
    const nativeLimit = nativeSessionBytes(this.policy);
    let bytes = Buffer.byteLength(JSON.stringify({ session: selected, review })) + 1024;
    if (files.reduce((sum, file) => sum + file.size, bytes) > limit)
      throw new Error('Session exceeds the bounded export budget.');
    const artifacts = [];
    for (const file of files) {
      const artifact = {
        name: file.name,
        contents: await readArtifact(this.store, file, nativeLimit),
      };
      bytes += Buffer.byteLength(JSON.stringify(artifact)) + 1;
      if (bytes > limit) throw new Error('Session exceeds the bounded export budget.');
      artifacts.push(artifact);
    }
    if (before !== revision(this.store))
      throw new Error('Storage changed during export; retry while idle.');
    const contents = JSON.stringify({
      format: 'vs-omp-session',
      version: 1,
      restoreSupported: false,
      session: selected,
      review,
      artifacts,
    });
    await writePrivateExport(destination, contents, limit);
  }
}
