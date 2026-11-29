const MAX_RESULTS = 8;
const MAX_LENGTH = 1200;

type ChildUsage = {
  id?: string;
  agent?: string;
  exitCode?: number;
  aborted?: boolean;
  tokens?: number;
  contextTokens?: number;
  contextWindow?: number;
  usage?: { input?: number; output?: number };
};

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function count(value: unknown): number | undefined {
  return positive(value) ? Math.trunc(value) : undefined;
}

function text(value: unknown, pattern: RegExp): string | undefined {
  return typeof value === 'string' && pattern.test(value) ? value : undefined;
}

function usage(value: unknown): { input?: number; output?: number } | undefined {
  if (!value || typeof value !== 'object') return;
  const record = value as Record<string, unknown>;
  const input = count(record.input);
  const output = count(record.output);
  return input === undefined && output === undefined ? undefined : { input, output };
}

function child(value: unknown): ChildUsage | undefined {
  if (!value || typeof value !== 'object') return;
  const record = value as Record<string, unknown>;
  const contextWindow = count(record.contextWindow) || undefined;
  const entry: ChildUsage = {
    id: text(record.id, /^[A-Za-z0-9_-]{1,64}$/),
    agent: text(record.agent, /^[A-Za-z0-9_.-]{1,64}$/),
    exitCode: count(record.exitCode),
    aborted: record.aborted === true ? true : undefined,
    tokens: count(record.tokens),
    contextTokens: count(record.contextTokens),
    contextWindow,
    usage: usage(record.usage),
  };
  return Object.values(entry).some((item) => item !== undefined) ? entry : undefined;
}

function status(child: ChildUsage): string {
  if (child.aborted) return 'stopped';
  if (child.exitCode === undefined) return 'unknown';
  return child.exitCode === 0 ? 'completed' : 'failed';
}

function amount(label: string, value: number | undefined): string | undefined {
  return value === undefined ? undefined : `${label} ${value}`;
}

function context(child: ChildUsage): string | undefined {
  if (child.contextTokens === undefined) return;
  const window = child.contextWindow === undefined ? '' : `/${child.contextWindow}`;
  return `context ${child.contextTokens}${window}`;
}

function line(child: ChildUsage): string {
  const name = child.id ?? 'child';
  const agent = child.agent ? ` (${child.agent})` : '';
  const fields = [
    status(child),
    child.tokens === undefined ? undefined : `${child.tokens} tokens`,
    context(child),
    amount('input', child.usage?.input),
    amount('output', child.usage?.output),
  ].filter((field): field is string => field !== undefined);
  return `- ${name}${agent}: ${fields.join(', ')}`;
}

/**
 * Render only child fields the runtime reported. Aggregate parent usage is
 * intentionally omitted, and unknown fields are hidden rather than zeroed.
 */
export function childSummary(details: unknown): string | undefined {
  if (!details || typeof details !== 'object') return;
  const results = (details as Record<string, unknown>).results;
  if (!Array.isArray(results)) return;
  const lines = results
    .slice(0, MAX_RESULTS)
    .map(child)
    .filter((entry): entry is ChildUsage => entry !== undefined)
    .map(line);
  if (!lines.length) return;
  const summary = `\n\nDelegated child usage (runtime-reported; parent footer is aggregate-only):\n${lines.join('\n')}`;
  return summary.length > MAX_LENGTH ? `${summary.slice(0, MAX_LENGTH)}…` : summary;
}
