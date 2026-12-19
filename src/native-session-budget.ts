export const NATIVE_SESSION_MIB_KEY = 'storage.maximumNativeSessionMiB';
export const NATIVE_SESSION_SETTING = `omp.${NATIVE_SESSION_MIB_KEY}`;
export const DEFAULT_NATIVE_SESSION_MIB = 128;
export const MIN_NATIVE_SESSION_MIB = 32;
export const MAX_NATIVE_SESSION_MIB = 1024;

export function nativeSessionMiB(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_NATIVE_SESSION_MIB;
  return Math.max(MIN_NATIVE_SESSION_MIB, Math.min(MAX_NATIVE_SESSION_MIB, Math.round(value)));
}

export function nativeSessionBudgetBytes(value: unknown): number {
  return nativeSessionMiB(value) * 1024 * 1024;
}

export function nativeSessionBudgetMiB(limitBytes: number): number {
  return Math.max(1, Math.round(limitBytes / (1024 * 1024)));
}

export function nativeSessionBudgetErrorText(limitBytes: number): string {
  return `Native session reached its ${nativeSessionBudgetMiB(limitBytes)} MB storage budget. Continue with context in a new session, export this session, or start a new session; existing history is retained.`;
}

export function nativeSessionBudgetTitle(limitBytes: number): string {
  return `OMP native session reached its ${nativeSessionBudgetMiB(limitBytes)} MB storage budget.`;
}
