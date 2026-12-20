import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

export const historyCommand = 'vs-omp-history';
export const MAX_HANDOFF_SUMMARY_BYTES = 512 * 1024;
const MAX_HISTORY_REQUEST_BYTES = 2 * 1024 * 1024;

export function assertPromptAllowed(text: string): void {
  if (
    text.trim().startsWith(`/${historyCommand}`) ||
    /^\/(?:new|clear|branch|rewind|tree|fork|resume|load)(?:\s|$)/.test(text.trim())
  )
    throw new Error('Use the sidebar session and history controls for this operation.');
}

const entryId = z.string().min(1).max(128);
const contextUsageSchema = z.object({
  tokens: z.number().nonnegative(),
  contextWindow: z.number().int().positive(),
});
export const historySnapshotSchema = z
  .object({
    sessionId: entryId,
    fileName: z
      .string()
      .regex(/^[\w.-]+\.jsonl$/)
      .optional(),
    leafId: entryId.nullable(),
    contextUsage: contextUsageSchema.optional(),
    entries: z.array(
      z
        .object({
          id: entryId,
          parentId: entryId.nullable(),
          type: z.string(),
          role: z.string().optional(),
          method: z.string().max(64).optional(),
          tokensBefore: z.number().finite().nonnegative().optional(),
          tokensAfter: z.number().finite().nonnegative().optional(),
        })
        .strict(),
    ),
  })
  .strict();
export type HistorySnapshot = z.infer<typeof historySnapshotSchema>;

export const handoffSummarySchema = z
  .object({
    entryId,
    method: z.string().max(64).optional(),
    summary: z.string().min(1).max(MAX_HANDOFF_SUMMARY_BYTES),
  })
  .strict();
export type HandoffSummary = z.infer<typeof handoffSummarySchema>;

const handoffSeedDetailsSchema = z
  .object({
    fromSessionId: z.string().min(1).max(128),
    fromLabel: z.string().max(200),
    createdAt: z.number().finite().nonnegative(),
  })
  .strict();
export type HandoffSeedDetails = z.infer<typeof handoffSeedDetailsSchema>;

export const historyRequestSchema = z.discriminatedUnion('action', [
  z.object({ id: z.uuid(), action: z.literal('inspect') }).strict(),
  z
    .object({
      id: z.uuid(),
      action: z.literal('resume'),
      fileName: z
        .string()
        .regex(/^[\w.-]+\.jsonl$/)
        .max(255),
    })
    .strict(),
  z
    .object({
      id: z.uuid(),
      action: z.literal('navigate'),
      sessionId: entryId,
      leafId: entryId.nullable(),
      entryId,
    })
    .strict(),
  z.object({ id: z.uuid(), action: z.literal('handoffSummary') }).strict(),
  z
    .object({
      id: z.uuid(),
      action: z.literal('seedHandoff'),
      customType: z.string().regex(/^[\w.-]{1,64}$/),
      content: z.string().min(1).max(MAX_HANDOFF_SUMMARY_BYTES),
      details: handoffSeedDetailsSchema,
    })
    .strict(),
]);
export type HistoryOperation =
  | { action: 'inspect' }
  | { action: 'resume'; fileName: string }
  | Omit<Extract<z.infer<typeof historyRequestSchema>, { action: 'navigate' }>, 'id'>;
export type HandoffSeedOperation = Omit<
  Extract<z.infer<typeof historyRequestSchema>, { action: 'seedHandoff' }>,
  'id'
>;

const historySnapshotResponseSchema = z
  .object({ id: z.uuid(), ok: z.literal(true), snapshot: historySnapshotSchema })
  .strict();
const handoffSummaryResponseSchema = z
  .object({ id: z.uuid(), ok: z.literal(true), handoff: handoffSummarySchema })
  .strict();
const historyErrorResponseSchema = z
  .object({ id: z.uuid(), ok: z.literal(false), error: z.string() })
  .strict();
export const historyResponseSchema = z.union([
  historySnapshotResponseSchema,
  handoffSummaryResponseSchema,
  historyErrorResponseSchema,
]);

interface HistoryEntry {
  id: string;
  parentId: string | null;
  type: string;
  message?: { role: string };
  method?: string;
  tokensBefore?: number;
  tokensAfter?: number;
  summary?: string;
  customType?: string;
  content?: unknown;
  details?: unknown;
}

interface HistoryContext {
  isIdle(): boolean;
  getContextUsage?(): unknown;
  navigateTree(targetId: string, options: { summarize: false }): Promise<{ cancelled: boolean }>;
  switchSession?(file: string): Promise<{ cancelled: boolean }>;
  sessionManager: {
    getSessionId(): string;
    getSessionFile?(): string | undefined;
    getLeafId(): string | null;
    getBranch(): HistoryEntry[];
  };
}

export interface HistoryApi {
  registerCommand(
    name: string,
    command: { description: string; handler(args: string, context: HistoryContext): Promise<void> },
  ): void;
  appendEntry(customType: string, data: unknown): void;
  sendMessage?(
    message: {
      customType?: string;
      content: string | { type: 'text'; text: string }[];
      display?: boolean;
      details?: unknown;
      attribution?: string;
    },
    options?: { triggerTurn?: boolean; deliverAs?: 'steer' | 'followUp' | 'nextTurn' | 'aside' },
  ): void;
}

async function exchangeOperation<Result>(
  directory: string,
  send: (text: string) => Promise<unknown>,
  operation: Record<string, unknown>,
  extract: (result: z.infer<typeof historyResponseSchema>) => Result,
): Promise<Result> {
  const id = randomUUID();
  const request = path.join(directory, `request-${id}.json`);
  const response = path.join(directory, `response-${id}.json`);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    await writeFile(request, JSON.stringify(historyRequestSchema.parse({ ...operation, id })), {
      mode: 0o600,
      flag: 'wx',
    });
    await send(`/${historyCommand} ${id}`);
    if ((await stat(response)).size > 2 * 1024 * 1024)
      throw new Error('History response exceeds the supported size.');
    const result = historyResponseSchema.parse(JSON.parse(await readFile(response, 'utf8')));
    if (result.id !== id) throw new Error('History response identity mismatch.');
    if (!result.ok) throw new Error(result.error);
    return extract(result);
  } finally {
    await Promise.all(
      [request, response, `${response}.tmp`].map((file) => rm(file, { force: true })),
    );
  }
}

function snapshotResult(result: z.infer<typeof historyResponseSchema>): HistorySnapshot {
  if (!('snapshot' in result)) throw new Error('History response was not a snapshot.');
  return result.snapshot;
}

export async function exchangeHistory(
  directory: string,
  send: (text: string) => Promise<unknown>,
  operation: HistoryOperation,
): Promise<HistorySnapshot> {
  return exchangeOperation(directory, send, operation, snapshotResult);
}

export async function exchangeHandoffSummary(
  directory: string,
  send: (text: string) => Promise<unknown>,
): Promise<HandoffSummary> {
  return exchangeOperation(directory, send, { action: 'handoffSummary' }, (result) => {
    if (!('handoff' in result)) throw new Error('History response was not a handoff summary.');
    return result.handoff;
  });
}

export async function exchangeHandoffSeed(
  directory: string,
  send: (text: string) => Promise<unknown>,
  operation: Omit<HandoffSeedOperation, 'action'>,
): Promise<HistorySnapshot> {
  return exchangeOperation(
    directory,
    send,
    { action: 'seedHandoff', ...operation },
    snapshotResult,
  );
}

function nativeContextUsage(context: HistoryContext) {
  try {
    const parsed = contextUsageSchema.safeParse(context.getContextUsage?.());
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function snapshot(context: HistoryContext): HistorySnapshot {
  const file = context.sessionManager.getSessionFile?.();
  const contextUsage = nativeContextUsage(context);
  return historySnapshotSchema.parse({
    sessionId: context.sessionManager.getSessionId(),
    fileName: file ? path.basename(file) : undefined,
    leafId: context.sessionManager.getLeafId(),
    ...(contextUsage ? { contextUsage } : {}),
    entries: context.sessionManager.getBranch().map((entry) => ({
      id: entry.id,
      parentId: entry.parentId,
      type: entry.type,
      role: entry.message?.role,
      ...(entry.method === undefined ? {} : { method: entry.method }),
      ...(entry.tokensBefore === undefined ? {} : { tokensBefore: entry.tokensBefore }),
      ...(entry.tokensAfter === undefined ? {} : { tokensAfter: entry.tokensAfter }),
    })),
  });
}

async function resumePrivateSession(fileName: string, context: HistoryContext): Promise<void> {
  const artifacts = process.env.VS_OMP_SESSION_DIR ?? process.env.VS_OMP_ARTIFACTS_ROOT;
  if (!artifacts || !context.switchSession)
    throw new Error('Private session resume is unavailable.');
  const root = await realpath(artifacts);
  const file = await realpath(path.join(root, fileName));
  if (path.dirname(file) !== root || !(await stat(file)).isFile())
    throw new Error('Session resume escaped private storage.');
  if ((await context.switchSession(file)).cancelled)
    throw new Error('Session resume was cancelled.');
}

async function navigateHistory(
  api: HistoryApi,
  request: Extract<z.infer<typeof historyRequestSchema>, { action: 'navigate' }>,
  context: HistoryContext,
): Promise<void> {
  const before = snapshot(context);
  if (request.sessionId !== before.sessionId || request.leafId !== before.leafId)
    throw new Error('History changed; refresh before retrying.');
  const targetIndex = before.entries.findIndex((entry) => entry.id === request.entryId);
  const target = before.entries[targetIndex];
  if (!target) throw new Error('The history target is not on the active branch.');
  const retained = before.entries
    .slice(0, targetIndex + (target.role === 'user' ? 0 : 1))
    .map((entry) => entry.id);
  const result = await context.navigateTree(target.id, { summarize: false });
  if (result.cancelled) throw new Error('History navigation was cancelled.');
  const after = snapshot(context);
  if (
    after.entries.length !== retained.length ||
    after.entries.some((entry, index) => entry.id !== retained[index])
  ) {
    throw new Error('OMP did not select the exact requested prefix; do not continue this session.');
  }
  api.appendEntry('vs-omp.history', { requestId: request.id });
}

function latestHandoffSummary(context: HistoryContext): HandoffSummary {
  const branch = context.sessionManager.getBranch();
  for (let index = branch.length - 1; index >= 0; index -= 1) {
    const entry = branch[index]!;
    if (entry.type !== 'compaction' || typeof entry.summary !== 'string') continue;
    if (!entry.summary.trim()) continue;
    if (Buffer.byteLength(entry.summary, 'utf8') > MAX_HANDOFF_SUMMARY_BYTES)
      throw new Error('Handoff summary exceeds the supported size.');
    return {
      entryId: entry.id,
      ...(entry.method === undefined ? {} : { method: entry.method }),
      summary: entry.summary,
    };
  }
  throw new Error('No handoff summary is available on the active branch.');
}

async function seedHandoff(
  api: HistoryApi,
  request: Extract<z.infer<typeof historyRequestSchema>, { action: 'seedHandoff' }>,
  context: HistoryContext,
): Promise<void> {
  if (typeof api.sendMessage !== 'function')
    throw new Error('Handoff context seeding is unavailable.');
  api.sendMessage(
    {
      customType: request.customType,
      content: [{ type: 'text', text: request.content }],
      display: false,
      details: request.details,
    },
    { triggerTurn: false },
  );
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    if (
      context.sessionManager
        .getBranch()
        .some((entry) => entry.type === 'custom_message' && entry.customType === request.customType)
    )
      return;
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('OMP did not retain the handoff context.');
}

export default function installHistory(api: HistoryApi): void {
  const directory = process.env.VS_OMP_HISTORY_DIR;
  if (!directory) return;
  api.registerCommand(historyCommand, {
    description: 'Private editor history control',
    handler: async (args, context) => {
      const id = z.uuid().parse(args.trim());
      let response: z.infer<typeof historyResponseSchema>;
      try {
        const requestFile = path.join(directory, `request-${id}.json`);
        if ((await stat(requestFile)).size > MAX_HISTORY_REQUEST_BYTES)
          throw new Error('History request exceeds the supported size.');
        const request = historyRequestSchema.parse(JSON.parse(await readFile(requestFile, 'utf8')));
        if (request.id !== id || !context.isIdle())
          throw new Error('History inspection requires an idle session.');
        if (request.action === 'resume') await resumePrivateSession(request.fileName, context);
        if (request.action === 'navigate') await navigateHistory(api, request, context);
        if (request.action === 'seedHandoff') await seedHandoff(api, request, context);
        response =
          request.action === 'handoffSummary'
            ? { id, ok: true, handoff: latestHandoffSummary(context) }
            : { id, ok: true, snapshot: snapshot(context) };
      } catch (error) {
        response = {
          id,
          ok: false,
          error: error instanceof Error ? error.message : 'History inspection failed.',
        };
      }
      const target = path.join(directory, `response-${id}.json`);
      await writeFile(`${target}.tmp`, JSON.stringify(response), { mode: 0o600, flag: 'wx' });
      await rename(`${target}.tmp`, target);
    },
  });
}
