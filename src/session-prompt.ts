import type { OmpClient } from './acp.js';
import { randomUUID } from 'node:crypto';
import { safeError } from './acp.js';
import { promptBlocks } from './prompt-blocks.js';
import type { HostTools } from './host-tools.js';
import type { HistorySnapshot } from './history.js';
import type { ContextAttachments } from './context.js';
import { applyCompactionUsage } from './session-presentation.js';
import { assertNativeBudget } from './storage-files.js';
import { TerminalStreamController } from './terminal-stream.js';
import type { TerminalStreamMessage } from './terminal-stream.js';
import { markPromptSent } from './stream-metrics.js';
import {
  bindTurnHistory,
  type Attachment,
  type SavedSession,
  type StateStore,
  type Turn,
} from './state.js';

interface PromptRun {
  client: OmpClient;
  tools: HostTools;
  store: StateStore;
  session: SavedSession;
  current: Turn;
  attached: Attachment[];
  attachments: ContextAttachments;
  abort: AbortController;
  cwd: string;
  valid: () => boolean;
  release: () => void;
  finishTools: () => Promise<void>;
  log: (message: string) => void;
  sendLive: (message: TerminalStreamMessage) => void;
}

function bump(current: Turn): void {
  current.revision = (current.revision ?? 0) + 1;
}

function settleCompletion(current: Turn, aborted: boolean, cancelled: boolean): void {
  current.status = aborted || cancelled ? 'cancelled' : 'completed';
  bump(current);
}

function settleFailure(current: Turn, cleanupFailed: boolean, aborted: boolean): void {
  current.status = cleanupFailed || !aborted ? 'failed' : 'cancelled';
  bump(current);
}

export function startTurn(session: SavedSession, text: string, attachments: Attachment[]): Turn {
  const current: Turn = {
    id: randomUUID(),
    prompt: text,
    startedAt: Date.now(),
    status: 'running',
    blocks: [],
    attachment: attachments[0],
    attachments,
  };
  session.turns.push(current);
  if (session.turns.length === 1) session.label = text.replace(/\s+/g, ' ').slice(0, 60);
  return current;
}

export async function finishHistory(run: PromptRun, before: HistorySnapshot | undefined) {
  const { client, current, session } = run;
  if (!before || !client.connected || !run.valid()) return;
  try {
    const after = await client.history();
    if (!run.valid()) return;
    applyCompactionUsage(session, current, before, after);
    bindTurnHistory(current, before, after);
    session.sessionFile = after.fileName;
  } catch (error) {
    // A prompt or cancellation can still own the single-flight guard, and the
    // probe can fail transiently. Only a lost capability update disables
    // history; keep the controls available for the next turn.
    run.log(`History probe failed; history controls remain available: ${safeError(error)}`);
  }
}

export async function runPrompt(run: PromptRun): Promise<void> {
  const { client, tools, store, session, current, abort } = run;
  const live = new TerminalStreamController({
    turn: () => current,
    observe: (terminalId, listener) =>
      tools.observeOutput({ sessionId: client.sessionId!, terminalId }, listener),
    send: run.sendLive,
  });
  const stopLive = () => live.close();
  abort.signal.addEventListener('abort', stopLive, { once: true });
  let before: HistorySnapshot | undefined;
  try {
    const result = await tools.run(
      {
        sessionId: client.sessionId!,
        owner: session.id,
        turnId: current.id,
        cwd: run.cwd,
        signal: abort.signal,
        valid: run.valid,
        observeTerminal: (terminal) => live.terminal(terminal),
      },
      async () => {
        await assertNativeBudget(store, session.id);
        if (client.historyAvailable) before = await client.history();
        await store.save();
        abort.signal.throwIfAborted();
        const attached = await Promise.all(
          run.attached.map(async (snapshot) => ({
            uri: snapshot.uri,
            ...(await run.attachments.payload(snapshot)),
          })),
        );
        const blocks = await promptBlocks(current.prompt, attached);
        markPromptSent(current);
        return client.prompt(blocks, abort.signal);
      },
    );
    settleCompletion(
      current,
      abort.signal.aborted && !run.valid(),
      result.stopReason === 'cancelled',
    );
  } catch (error) {
    settleFailure(current, tools.cleanupFailed, abort.signal.aborted);
    if (tools.cleanupFailed) await run.finishTools().finally(() => client.stop());
    if (current.status === 'failed') throw error;
  } finally {
    const aborted = abort.signal.aborted;
    current.endedAt = Date.now();
    bump(current);
    run.release();
    abort.abort();
    abort.signal.removeEventListener('abort', stopLive);
    live.close();
    await store.save();
    if (!aborted) {
      await finishHistory(run, before);
      if (run.valid()) await store.save();
    }
  }
}
