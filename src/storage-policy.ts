import { DEFAULT_NATIVE_SESSION_MIB } from './native-session-budget.js';

export const DEFAULT_STATE_BUDGET_MIB = 128;

export const retentionPolicy = {
  inactiveDays: 30,
  maximumStateBytes: DEFAULT_STATE_BUDGET_MIB * 1024 * 1024,
  maximumStorageBytes: 256 * 1024 * 1024,
  stateSoftWatermark: 0.9,
  stateEvictionTarget: 0.8,
  totalEvictionTarget: 0.9,
  archivedRetentionDays: 7,
  archivePolicyGraceMs: 24 * 60 * 60 * 1000,
  maximumSessionTurns: 5000,
  maximumTranscriptBytes: 64 * 1024 * 1024,
  maximumArtifactBytes: DEFAULT_NATIVE_SESSION_MIB * 1024 * 1024,
  maximumExportBytes: 128 * 1024 * 1024,
  maximumScanFiles: 4096,
  maximumStorageScanFiles: 4096,
  maximumRemovalFiles: 128,
} as const;
