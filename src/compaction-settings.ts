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

// Connect reads the setting once; the retained value keeps Status honest even
// after the user edits the setting mid-session, until the next connect or clear.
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
