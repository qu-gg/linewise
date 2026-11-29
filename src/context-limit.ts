import { z } from 'zod';
import {
  MAX_COMPACTION_THRESHOLD_TOKENS,
  MIN_COMPACTION_THRESHOLD_TOKENS,
  parseCompactionThreshold,
} from './compaction-settings.js';

const modelCatalogSchema = z.object({ models: z.array(z.unknown()) });
const modelWindowSchema = z.object({
  selector: z.string().min(1),
  contextWindow: z.number().int().positive(),
});

export const CONTEXT_LIMIT_PRESETS = [128_000, 256_000, 512_000] as const;
// -1 means "leave OMP's own limit alone", which is the model's real window.
export const CONTEXT_LIMIT_MAX = -1;

export interface ModelContextWindow {
  selector: string;
  contextWindow: number;
}

export interface ContextLimitOption {
  value: number;
  label: string;
  disabled: boolean;
  selected: boolean;
}

export interface ContextLimitPresentation {
  available: boolean;
  contextWindow?: number;
  options: ContextLimitOption[];
}

export function parseModelCatalog(source: string): ModelContextWindow[] {
  try {
    const parsed = modelCatalogSchema.safeParse(JSON.parse(source));
    if (!parsed.success) return [];
    return parsed.data.models.flatMap((entry) => {
      const model = modelWindowSchema.safeParse(entry);
      return model.success ? [model.data] : [];
    });
  } catch {
    return [];
  }
}

function selectorCandidates(selector: string): string[] {
  const normalized = selector.trim();
  if (!normalized) return [];
  const candidates = [normalized];
  // OMP route suffixes (for example @nebius) do not change the base model window.
  const route = normalized.indexOf('@');
  if (route > 0) candidates.push(normalized.slice(0, route));
  return candidates;
}

export function modelContextWindow(
  models: readonly ModelContextWindow[],
  selector: string | undefined,
): number | undefined {
  if (!selector) return undefined;
  for (const candidate of selectorCandidates(selector)) {
    const match = models.find((model) => model.selector === candidate);
    if (match) return match.contextWindow;
  }
  return undefined;
}

export function formatContextWindow(tokens: number): string {
  if (tokens % 1_000_000 === 0) return `${tokens / 1_000_000}M`;
  if (tokens < 1_000_000 && tokens % 1_000 === 0) return `${tokens / 1_000}K`;
  return String(tokens).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function contextLimitSetting(tokens: number): number {
  if (tokens === CONTEXT_LIMIT_MAX) return CONTEXT_LIMIT_MAX;
  const threshold = parseCompactionThreshold(tokens);
  if (threshold === undefined)
    throw new Error(
      `Context limit must be Max or an exact whole number from ${MIN_COMPACTION_THRESHOLD_TOKENS} to ${MAX_COMPACTION_THRESHOLD_TOKENS} tokens.`,
    );
  return threshold;
}

function isPreset(value: number): boolean {
  return CONTEXT_LIMIT_PRESETS.includes(value as (typeof CONTEXT_LIMIT_PRESETS)[number]);
}

function customThreshold(threshold: number | undefined, cap: number): number | undefined {
  if (threshold === undefined) return undefined;
  if (threshold >= cap) return undefined;
  return isPreset(threshold) ? undefined : threshold;
}

function maxSelected(threshold: number | undefined, cap: number): boolean {
  if (threshold === undefined) return true;
  if (threshold > cap) return true;
  return threshold === cap && !isPreset(cap);
}

export function contextLimitOptions(cap: number, requested: unknown): ContextLimitOption[] {
  const threshold = parseCompactionThreshold(requested);
  const custom = customThreshold(threshold, cap);
  const options: ContextLimitOption[] = CONTEXT_LIMIT_PRESETS.map((value) => ({
    value,
    label: formatContextWindow(value),
    disabled: value > cap,
    selected: value <= cap && threshold === value,
  }));
  if (custom !== undefined) {
    const index = options.findIndex((option) => option.value > custom);
    options.splice(index < 0 ? options.length : index, 0, {
      value: custom,
      label: formatContextWindow(custom),
      disabled: false,
      selected: true,
    });
  }
  options.push({
    value: CONTEXT_LIMIT_MAX,
    label: `Max (${formatContextWindow(cap)})`,
    disabled: false,
    selected: maxSelected(threshold, cap),
  });
  return options;
}

export class ContextLimitState {
  private cap: number | undefined;

  read(catalog: string, selector: string | undefined): void {
    this.cap = modelContextWindow(parseModelCatalog(catalog), selector);
  }

  clear(): void {
    this.cap = undefined;
  }

  get contextWindow(): number | undefined {
    return this.cap;
  }

  presentation(requested: unknown, connected: boolean): ContextLimitPresentation {
    if (!connected || this.cap === undefined)
      return { available: false, contextWindow: this.cap, options: [] };
    return {
      available: true,
      contextWindow: this.cap,
      options: contextLimitOptions(this.cap, requested),
    };
  }
}
