import type { TerminalObservation } from './terminal.js';
import { safeError } from './acp.js';

export interface ToolScope {
  sessionId: string;
  owner: string;
  turnId?: string;
  cwd: string;
  signal: AbortSignal;
  valid(): boolean;
  observeTerminal?(terminal: TerminalObservation): void;
}

export interface ToolCleanupTarget {
  readonly cleanupFailed: boolean;
  readonly cleanupCause?: unknown;
  finish(preserveBrowser?: boolean): Promise<void>;
}

export type ToolCleanupResult =
  { status: 'clean' } | { status: 'failed'; message: string; cause?: unknown };

export function cleanupFailureMessage(tools: ToolCleanupTarget, error?: unknown): string {
  const cause = error instanceof Error ? error.cause : undefined;
  const detail = safeError(
    cause ?? error ?? tools.cleanupCause ?? 'terminal process-group cleanup failed',
  );
  return `Terminal cleanup failed: ${detail}. Reconnect to replace the failed tool scope.`;
}

/** Finish a tool scope, or report the quarantined scope for a fresh reconnect. */
export async function finishToolScope(
  tools: ToolCleanupTarget | undefined,
  preserveBrowser = false,
): Promise<ToolCleanupResult> {
  if (!tools) return { status: 'clean' };
  if (tools.cleanupFailed) return { status: 'failed', message: cleanupFailureMessage(tools) };
  try {
    await tools.finish(preserveBrowser);
    return { status: 'clean' };
  } catch (error) {
    return { status: 'failed', message: cleanupFailureMessage(tools, error), cause: error };
  }
}
