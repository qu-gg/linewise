export const COMPACTION_THRESHOLD_KEY = 'context.compactionThresholdTokens';
export const COMPACTION_THRESHOLD_SETTING = `omp.${COMPACTION_THRESHOLD_KEY}`;
export const DEFAULT_COMPACTION_THRESHOLD_TOKENS = -1;
export const MIN_COMPACTION_THRESHOLD_TOKENS = 16_000;
export const MAX_COMPACTION_THRESHOLD_TOKENS = 1_000_000;

export interface CompactionThresholdConfig {
  compaction: { thresholdTokens: number };
}

// The default (-1) and unset values leave OMP's own threshold untouched. Anything
// outside the documented whole-token range is ignored rather than clamped.
export function parseCompactionThreshold(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value)) return undefined;
  if (value < MIN_COMPACTION_THRESHOLD_TOKENS || value > MAX_COMPACTION_THRESHOLD_TOKENS)
    return undefined;
  return value;
}

export function compactionThresholdConfig(value: unknown): CompactionThresholdConfig | undefined {
  const threshold = parseCompactionThreshold(value);
  return threshold === undefined ? undefined : { compaction: { thresholdTokens: threshold } };
}

export interface CompactionConfiguration {
  get<T>(key: string, fallback: T): T;
}

// Each connect or reconnect reads the setting once; the retained value keeps
// Status honest after an external edit until the next connect or clear.
export class CompactionThresholdState {
  private tokens: number | undefined;

  read(configuration: CompactionConfiguration): number | undefined {
    this.tokens = parseCompactionThreshold(
      configuration.get<unknown>(COMPACTION_THRESHOLD_KEY, DEFAULT_COMPACTION_THRESHOLD_TOKENS),
    );
    return this.tokens;
  }

  clear(): void {
    this.tokens = undefined;
  }

  get value(): number | undefined {
    return this.tokens;
  }
}

export const COMPACTION_PERCENT_KEY = 'context.compactionThresholdPercent';
export const COMPACTION_PERCENT_SETTING = `omp.${COMPACTION_PERCENT_KEY}`;
export const COMPACTION_KEEP_RECENT_KEY = 'context.compactionKeepRecentTokens';
export const COMPACTION_KEEP_RECENT_SETTING = `omp.${COMPACTION_KEEP_RECENT_KEY}`;
export const COMPACTION_RESERVE_KEY = 'context.compactionReserveTokens';
export const COMPACTION_RESERVE_SETTING = `omp.${COMPACTION_RESERVE_KEY}`;
export const DEFAULT_COMPACTION_THRESHOLD_PERCENT = -1;
export const DEFAULT_COMPACTION_KEEP_RECENT_TOKENS = -1;
export const DEFAULT_COMPACTION_RESERVE_TOKENS = -1;
export const MIN_COMPACTION_LIMIT_TOKENS = 1_000;
export const MAX_COMPACTION_LIMIT_TOKENS = 1_000_000;
// OMP defaults compaction.midTurnEnabled to true; Linewise prefers its post-turn check.
export const COMPACTION_MID_TURN_ENABLED = false;

export interface CompactionPolicy {
  thresholdTokens?: number;
  thresholdPercent?: number;
  keepRecentTokens?: number;
  reserveTokens?: number;
}

export interface CompactionPolicyConfig {
  compaction: CompactionPolicy & { midTurnEnabled: boolean };
}

function wholeInRange(value: unknown, minimum: number, maximum: number): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value)) return undefined;
  if (value < minimum || value > maximum) return undefined;
  return value;
}

export function parseCompactionPercent(value: unknown): number | undefined {
  return wholeInRange(value, 1, 99);
}

export function parseCompactionLimit(value: unknown): number | undefined {
  return wholeInRange(value, MIN_COMPACTION_LIMIT_TOKENS, MAX_COMPACTION_LIMIT_TOKENS);
}

// A fixed token limit outranks the percentage just as OMP applies it; omit the
// losing knob rather than emitting contradictory policy.
export function compactionPolicyConfig(policy: CompactionPolicy): CompactionPolicyConfig {
  const tokens = parseCompactionThreshold(policy.thresholdTokens);
  const percent =
    tokens === undefined ? parseCompactionPercent(policy.thresholdPercent) : undefined;
  const keepRecent = parseCompactionLimit(policy.keepRecentTokens);
  const reserve = parseCompactionLimit(policy.reserveTokens);
  return {
    compaction: {
      midTurnEnabled: COMPACTION_MID_TURN_ENABLED,
      ...(tokens === undefined ? {} : { thresholdTokens: tokens }),
      ...(percent === undefined ? {} : { thresholdPercent: percent }),
      ...(keepRecent === undefined ? {} : { keepRecentTokens: keepRecent }),
      ...(reserve === undefined ? {} : { reserveTokens: reserve }),
    },
  };
}

export class CompactionPolicyState {
  private settings: CompactionPolicy = {};

  read(configuration: CompactionConfiguration): CompactionPolicy {
    this.settings = {
      thresholdTokens: parseCompactionThreshold(
        configuration.get<unknown>(COMPACTION_THRESHOLD_KEY, DEFAULT_COMPACTION_THRESHOLD_TOKENS),
      ),
      thresholdPercent: parseCompactionPercent(
        configuration.get<unknown>(COMPACTION_PERCENT_KEY, DEFAULT_COMPACTION_THRESHOLD_PERCENT),
      ),
      keepRecentTokens: parseCompactionLimit(
        configuration.get<unknown>(
          COMPACTION_KEEP_RECENT_KEY,
          DEFAULT_COMPACTION_KEEP_RECENT_TOKENS,
        ),
      ),
      reserveTokens: parseCompactionLimit(
        configuration.get<unknown>(COMPACTION_RESERVE_KEY, DEFAULT_COMPACTION_RESERVE_TOKENS),
      ),
    };
    return this.settings;
  }

  clear(): void {
    this.settings = {};
  }

  get value(): CompactionPolicy {
    return this.settings;
  }
}
