import type { SessionNotification } from '@agentclientprotocol/sdk';
import { selectOptions, type OmpClient } from './acp.js';
import { providerOf } from './model-picker.js';
import { applyToolInput, updateRetry, updateTurn, type RetryEvent } from './session-updates.js';
import { parseUsage, sessionTurnCount, type SavedSession, type Turn } from './state.js';
import type { HistorySnapshot } from './history.js';
import type { AppliedRoute } from './model-route.js';

export function applyNativeToolInput(
  current: Turn | undefined,
  turnId: string,
  toolCallId: string,
  input: unknown,
): boolean {
  if (!current || current.id !== turnId) return false;
  applyToolInput(current, toolCallId, input);
  return true;
}
export function applyRetryNotification(current: Turn | undefined, event: RetryEvent): boolean {
  if (!current) return false;
  updateRetry(current, event);
  return true;
}

export function applyNotification(
  client: OmpClient,
  session: SavedSession | undefined,
  current: Turn | undefined,
  notification: SessionNotification,
  commands: string[],
  connecting: boolean,
) {
  if (!notification || typeof notification !== 'object') return commands;
  if (notification.sessionId !== client.sessionId) return commands;
  const update = notification.update;
  if (!update || typeof update !== 'object' || typeof update.sessionUpdate !== 'string')
    return commands;
  applyModeUpdate(client, update);
  if (update.sessionUpdate === 'config_option_update' && Array.isArray(update.configOptions))
    client.configOptions = update.configOptions;
  if (
    update.sessionUpdate === 'available_commands_update' &&
    Array.isArray(update.availableCommands)
  )
    commands = update.availableCommands
      .filter((command) => command && typeof command.name === 'string')
      .map((command) => command.name);
  applyUsage(session, update, connecting);
  if (current) {
    const model = client.configOptions.find((option) => option.id === 'model')?.currentValue;
    updateTurn(current, update, commands, typeof model === 'string' ? model : undefined);
  }
  return commands;
}

function applyModeUpdate(client: OmpClient, update: SessionNotification['update']): void {
  if (update.sessionUpdate !== 'current_mode_update' || typeof update.currentModeId !== 'string')
    return;
  client.configOptions = client.configOptions.map((option) =>
    option.id === 'mode' && option.type === 'select'
      ? { ...option, currentValue: update.currentModeId }
      : option,
  );
}

function applyUsage(
  session: SavedSession | undefined,
  update: SessionNotification['update'],
  connecting: boolean,
) {
  if (update.sessionUpdate !== 'usage_update') return;
  const usage = parseUsage(update);
  if (session && usage && !connecting) session.usage = usage;
}

export function applyCompactionUsage(
  session: SavedSession,
  current: Turn,
  before: HistorySnapshot,
  after: HistorySnapshot,
) {
  if (current.status !== 'completed' || before.sessionId !== after.sessionId) return;
  if (!after.contextUsage) return;
  const previous = new Set(before.entries.map((entry) => entry.id));
  const compacted = after.entries.findLast(
    (entry) => entry.type === 'compaction' && !previous.has(entry.id),
  );
  if (!compacted) return;
  session.usage = {
    ...session.usage,
    used: after.contextUsage.tokens,
    size: after.contextUsage.contextWindow,
    stale: false,
  };
  recordCompaction(current, compacted, after.contextUsage.tokens);
}

function recordCompaction(
  current: Turn,
  compacted: HistorySnapshot['entries'][number],
  fallbackTokens: number,
) {
  const tokens = compacted.tokensAfter ?? fallbackTokens;
  const before =
    compacted.tokensBefore === undefined
      ? ''
      : ` (from ${new Intl.NumberFormat('en-US').format(compacted.tokensBefore)})`;
  const method = compacted.method ? ` via ${compacted.method}` : '';
  const block = current.blocks.findLast((candidate) => candidate.kind === 'compaction') ?? {
    id: `compaction:${compacted.id}`,
    kind: 'compaction' as const,
    text: '',
  };
  block.text = `Context compacted at ${new Intl.NumberFormat('en-US').format(tokens)} tokens${before}${method}.`;
  block.title = compacted.method ? `${compacted.method} compaction` : 'Context compaction';
  block.status = 'completed';
  if (!current.blocks.includes(block)) current.blocks.push(block);
  current.revision = (current.revision ?? 0) + 1;
}

export function connectionPresentation(
  client: OmpClient | undefined,
  session: SavedSession | undefined,
) {
  return {
    connected: Boolean(client?.connected),
    canHistory: Boolean(
      client?.connected && client.historyAvailable && !session?.historyTransition,
    ),
  };
}

export const PROMPT_HISTORY_LIMIT = 50;

interface PromptCandidate {
  prompt: string;
  at: number;
}

function sameRootCandidates(
  sessions: readonly SavedSession[],
  active: SavedSession,
): PromptCandidate[] {
  const candidates: PromptCandidate[] = [];
  for (const saved of sessions) {
    if (saved.id === active.id || saved.root !== active.root) continue;
    for (const turn of saved.turns)
      candidates.push({ prompt: turn.prompt, at: turn.endedAt ?? turn.startedAt });
  }
  return candidates;
}

function uniqueRecent(candidates: readonly PromptCandidate[]): string[] {
  const seen = new Set<string>();
  const recent: string[] = [];
  for (const candidate of candidates) {
    if (!candidate.prompt.trim() || seen.has(candidate.prompt)) continue;
    seen.add(candidate.prompt);
    recent.push(candidate.prompt);
    if (recent.length === PROMPT_HISTORY_LIMIT) break;
  }
  return recent;
}

// The composer traverses the active session's prompts from its turns, so recall
// only carries bounded, deduplicated prompts from other retained same-root sessions.
export function promptRecents(
  sessions: readonly SavedSession[],
  active: SavedSession | undefined,
): string[] {
  if (!active) return [];
  const candidates = sameRootCandidates(sessions, active);
  candidates.sort((left, right) => right.at - left.at);
  return uniqueRecent(candidates);
}

function sessionName(session: SavedSession | undefined): string {
  if (session?.title !== undefined) return session.title;
  if (session && (session.turns.length > 0 || session.handoff)) return session.label;
  return 'New Session';
}

export function sessionPresentation(session: SavedSession | undefined) {
  return {
    sessionId: session?.id,
    session: sessionName(session),
    turns: session?.turns ?? [],
    turnCount: sessionTurnCount(session),
    context: session?.usage,
  };
}

export function configPresentation(client: OmpClient | undefined, route?: AppliedRoute) {
  return (client?.configOptions ?? [])
    .filter((option) => ['model', 'thinking', 'mode'].includes(option.id))
    .map((option) => {
      const value = String(option.currentValue);
      const options = selectOptions(option);
      if (option.id === 'model') {
        const current = options.find((choice) => choice.value === value);
        return {
          id: option.id,
          name: option.name,
          value,
          label: current?.name ?? value,
          provider: providerOf(value),
          route,
        };
      }
      return { id: option.id, name: option.name, value, options };
    });
}
