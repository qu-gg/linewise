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
  const id =
    typeof record.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(record.id)
      ? record.id
      : undefined;
  const agent =
    typeof record.agent === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(record.agent)
      ? record.agent
      : undefined;
  const exitCode = count(record.exitCode);
  const aborted = record.aborted === true ? true : undefined;
  const tokens = count(record.tokens);
  const contextTokens = count(record.contextTokens);
  const contextWindow =
    positive(record.contextWindow) && record.contextWindow > 0
      ? Math.trunc(record.contextWindow)
      : undefined;
  const childUsage = usage(record.usage);
  if (
    id === undefined &&
    agent === undefined &&
    exitCode === undefined &&
    aborted === undefined &&
    tokens === undefined &&
    contextTokens === undefined &&
    contextWindow === undefined &&
    childUsage === undefined
  )
    return;
  return { id, agent, exitCode, aborted, tokens, contextTokens, contextWindow, usage: childUsage };
}

function status(child: ChildUsage): string {
  if (child.aborted) return 'stopped';
  if (child.exitCode === undefined) return 'unknown';
  return child.exitCode === 0 ? 'completed' : 'failed';
}

function line(child: ChildUsage): string {
  const name = child.id ?? 'child';
  const agent = child.agent ? ` (${child.agent})` : '';
  const fields = [status(child)];
  if (child.tokens !== undefined) fields.push(`${child.tokens} tokens`);
  if (child.contextTokens !== undefined && child.contextWindow !== undefined)
    fields.push(`context ${child.contextTokens}/${child.contextWindow}`);
  else if (child.contextTokens !== undefined) fields.push(`context ${child.contextTokens}`);
  if (child.usage?.input !== undefined) fields.push(`input ${child.usage.input}`);
  if (child.usage?.output !== undefined) fields.push(`output ${child.usage.output}`);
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
