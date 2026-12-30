import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { writeMemoryResponse } from './memory-client.js';
import {
  memoryCommand,
  memoryFileSchema,
  memoryItemSchema,
  memoryMutationSchema,
  memoryRequestSchema,
  memoryStatusSchema,
  type MemoryFile,
  type MemoryItem,
  type MemoryRequest,
  type MemoryResponse,
  type MemoryStatus,
  type MemorySuccess,
} from './memory-protocol.js';

const MAX_LOCAL_FILE = 256 * 1024;
const MAX_LOCAL_TOTAL = 1024 * 1024;
const LOCAL_FILES = ['MEMORY.md', 'learned.md', 'memory_summary.md'];
const stores = new Set(['working', 'episodic', 'fact']);

export interface MemoryRuntime {
  status(): Promise<unknown>;
  search(query: string, options?: { limit?: number }): Promise<{ items?: unknown[] }>;
}

interface MemoryRow {
  id?: unknown;
  content?: unknown;
  memory_type?: unknown;
  source?: unknown;
  timestamp?: unknown;
  importance?: unknown;
  veracity?: unknown;
  session_id?: unknown;
}

type MaybePromise<Result> = Result | Promise<Result>;

export interface MemoryState {
  getScopedMemory(
    id: string,
  ): MaybePromise<{ row: MemoryRow; bank: string; store?: string } | null | undefined>;
  editScopedMemory(
    op: 'forget' | 'invalidate',
    id: string,
    options: { replacementId?: string },
  ): MaybePromise<{ status: string; bank?: string; store?: string }>;
}

export interface MemoryContext {
  cwd: string;
  isIdle(): boolean;
  sessionManager: { getSessionId(): string };
  memory?: MemoryRuntime;
}

export interface LiveSession {
  sessionManager?: { getSessionId?(): string };
  getMnemopiSessionState?(): MemoryState | undefined;
}

export interface MemoryHost {
  agentDir(): string | undefined;
  liveSession(sessionId: string): Promise<LiveSession | undefined>;
  listFiles?(root: string): Promise<MemoryFile[]>;
}

interface Registry {
  global?(): { list?(): Array<{ session?: LiveSession }> };
}

interface HostSdk {
  AgentRegistry?: Registry;
}

export interface MemoryBridgeApi {
  registerCommand(
    name: string,
    command: { description: string; handler(args: string, context: MemoryContext): Promise<void> },
  ): void;
  pi?: HostSdk & { settings?: { getAgentDir?(): string } };
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

function countValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

export function normalizeStatus(raw: unknown): MemoryStatus {
  const value = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const status: Record<string, unknown> = {
    backend: stringValue(value.backend) ?? 'unknown',
    active: value.active === true,
    writable: value.writable === true,
    searchable: value.searchable === true,
  };
  const scope = stringValue(value.scope);
  if (scope) status.scope = scope.slice(0, 64);
  const lastMemory = stringValue(value.lastMemory);
  if (lastMemory) status.lastMemory = lastMemory.slice(0, 64);
  const message = stringValue(value.message);
  if (message) status.message = message.slice(0, 1024);
  const working = countValue(value.workingCount);
  if (working !== undefined) status.workingCount = working;
  const episodic = countValue(value.episodicCount);
  if (episodic !== undefined) status.episodicCount = episodic;
  return memoryStatusSchema.parse(status);
}

function runtime(context: MemoryContext): MemoryRuntime {
  if (!context.memory) throw new Error('The active session has no structured memory runtime.');
  return context.memory;
}

async function backend(context: MemoryContext): Promise<MemoryStatus> {
  return normalizeStatus(await runtime(context).status());
}

export function rowItem(found: { row: MemoryRow; bank: string; store?: string }): MemoryItem {
  const row = found.row;
  const item: Record<string, unknown> = {
    id: stringValue(row.id) ?? '',
    content: stringValue(row.content) ?? '',
    bank: found.bank,
  };
  const fields: Array<[string, unknown]> = [
    ['source', row.source],
    ['timestamp', row.timestamp],
    ['veracity', row.veracity],
    ['memoryType', row.memory_type],
    ['sessionId', row.session_id],
  ];
  for (const [key, value] of fields) {
    const text = stringValue(value);
    if (text) item[key] = text;
  }
  if (typeof row.importance === 'number') item.importance = row.importance;
  if (found.store && stores.has(found.store)) item.store = found.store;
  return memoryItemSchema.parse(item);
}

function searchItem(raw: unknown): MemoryItem | undefined {
  if (!raw || typeof raw !== 'object') return;
  const item = raw as Record<string, unknown>;
  const id = stringValue(item.id);
  const content = stringValue(item.content);
  if (!id || content === undefined) return;
  const result: Record<string, unknown> = { id, content };
  const source = stringValue(item.source);
  if (source) result.source = source;
  const timestamp = stringValue(item.timestamp);
  if (timestamp) result.timestamp = timestamp;
  if (typeof item.score === 'number') result.score = item.score;
  const parsed = memoryItemSchema.safeParse(result);
  return parsed.success ? parsed.data : undefined;
}

async function state(context: MemoryContext, host: MemoryHost): Promise<MemoryState> {
  if ((await backend(context)).backend !== 'mnemopi')
    throw new Error('Forget and invalidate require memory.backend=mnemopi.');
  const session = await host.liveSession(context.sessionManager.getSessionId());
  const value = session?.getMnemopiSessionState?.();
  if (!value)
    throw new Error(
      'The pinned OMP memory adapter is unavailable for this session. Update OMP and retry.',
    );
  return value;
}

async function statusAction(
  request: MemoryRequest,
  context: MemoryContext,
): Promise<MemorySuccess> {
  if (request.action !== 'status') throw new Error('Unexpected memory action.');
  return { id: request.id, ok: true, kind: 'status', status: await backend(context) };
}

async function searchAction(
  request: MemoryRequest,
  context: MemoryContext,
): Promise<MemorySuccess> {
  if (request.action !== 'search') throw new Error('Unexpected memory action.');
  const result = await runtime(context).search(request.query, { limit: request.limit ?? 20 });
  const items = (result.items ?? [])
    .slice(0, 50)
    .map(searchItem)
    .filter((item): item is MemoryItem => Boolean(item));
  return { id: request.id, ok: true, kind: 'search', items };
}

async function inspectAction(
  request: MemoryRequest,
  context: MemoryContext,
  host: MemoryHost,
): Promise<MemorySuccess> {
  if (request.action !== 'inspect') throw new Error('Unexpected memory action.');
  const found = await (await state(context, host)).getScopedMemory(request.memoryId);
  if (!found)
    throw new Error(`Memory ${request.memoryId} is not in the active session's scoped banks.`);
  return { id: request.id, ok: true, kind: 'inspect', item: rowItem(found) };
}

async function mutationAction(
  request: MemoryRequest,
  context: MemoryContext,
  host: MemoryHost,
): Promise<MemorySuccess> {
  if (request.action !== 'forget' && request.action !== 'invalidate')
    throw new Error('Unexpected memory action.');
  const result = await (
    await state(context, host)
  ).editScopedMemory(request.action, request.memoryId, {
    ...(request.action === 'invalidate' && request.replacementId
      ? { replacementId: request.replacementId }
      : {}),
  });
  const mutation = memoryMutationSchema.parse(result);
  if (mutation.status !== 'deleted' && mutation.status !== 'invalidated')
    throw new Error(`Memory ${request.memoryId} is ${mutation.status}.`);
  return { id: request.id, ok: true, kind: 'mutation', mutation };
}

async function localAction(
  request: MemoryRequest,
  context: MemoryContext,
  host: MemoryHost,
): Promise<MemorySuccess> {
  if (request.action !== 'local') throw new Error('Unexpected memory action.');
  if ((await backend(context)).backend !== 'local')
    throw new Error('File-backed memory is only available with memory.backend=local.');
  const agentDir = host.agentDir();
  if (!agentDir) throw new Error('The local memory root is unavailable.');
  const root = path.join(agentDir, 'memories', 'state', context.cwd);
  const files = await (host.listFiles ?? listLocalFiles)(root);
  return { id: request.id, ok: true, kind: 'local', files };
}

const actions: Record<
  MemoryRequest['action'],
  (request: MemoryRequest, context: MemoryContext, host: MemoryHost) => Promise<MemorySuccess>
> = {
  status: statusAction,
  search: searchAction,
  inspect: inspectAction,
  local: localAction,
  forget: mutationAction,
  invalidate: mutationAction,
};

export async function dispatchMemory(
  request: MemoryRequest,
  context: MemoryContext,
  host: MemoryHost,
): Promise<MemorySuccess> {
  if (!context.isIdle()) throw new Error('Memory inspection requires an idle session.');
  if (context.sessionManager.getSessionId() !== request.sessionId)
    throw new Error('Memory request belongs to a stale session.');
  return actions[request.action](request, context, host);
}

function relative(name: string): string {
  return name.split(path.sep).join('/');
}

async function readLocalFile(root: string, name: string): Promise<MemoryFile | undefined> {
  let real: string;
  try {
    real = await realpath(path.join(root, name));
  } catch {
    return;
  }
  if (real !== root && !real.startsWith(`${root}${path.sep}`)) return;
  const info = await stat(real);
  if (!info.isFile() || info.size > MAX_LOCAL_FILE) return;
  const content = await readFile(real, 'utf8');
  return memoryFileSchema.parse({ name: relative(name), bytes: info.size, content });
}

export async function listLocalFiles(root: string): Promise<MemoryFile[]> {
  let realRoot: string;
  try {
    realRoot = await realpath(root);
  } catch {
    return [];
  }
  const names = [...LOCAL_FILES];
  try {
    const entries = await readdir(path.join(realRoot, 'skills'), { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith('.'))
        names.push(path.join('skills', entry.name, 'SKILL.md'));
    }
  } catch {
    // A project without generated skills has only the root artifacts.
  }
  const files: MemoryFile[] = [];
  let total = 0;
  for (const name of names) {
    const file = await readLocalFile(realRoot, name);
    if (!file || total + file.bytes > MAX_LOCAL_TOTAL) continue;
    total += file.bytes;
    files.push(file);
  }
  return files;
}

function hostSdk(api: MemoryBridgeApi): HostSdk {
  if (!api.pi?.AgentRegistry)
    throw new Error('The pinned OMP extension memory API is unavailable.');
  return api.pi;
}

async function liveSession(
  api: MemoryBridgeApi,
  sessionId: string,
): Promise<LiveSession | undefined> {
  const entries = hostSdk(api).AgentRegistry?.global?.().list?.() ?? [];
  return entries
    .map((entry) => entry.session)
    .find((session) => session?.sessionManager?.getSessionId?.() === sessionId);
}

function defaultHost(api: MemoryBridgeApi): MemoryHost {
  return {
    agentDir: () => api.pi?.settings?.getAgentDir?.(),
    liveSession: (sessionId) => liveSession(api, sessionId),
    listFiles: listLocalFiles,
  };
}

export default function installMemoryBridge(api: MemoryBridgeApi): void {
  const directory = process.env.VS_OMP_MEMORY_DIR;
  if (!directory) return;
  api.registerCommand(memoryCommand, {
    description: 'Private editor memory control',
    handler: async (args, context) => {
      const parsed = z.uuid().safeParse(args.trim());
      if (!parsed.success) return;
      const id = parsed.data;
      let response: MemoryResponse;
      try {
        const requestFile = path.join(directory, `memory-request-${id}.json`);
        if ((await stat(requestFile)).size > 4096)
          throw new Error('Memory request exceeds the supported size.');
        const request = memoryRequestSchema.parse(JSON.parse(await readFile(requestFile, 'utf8')));
        if (request.id !== id) throw new Error('Memory request identity mismatch.');
        response = await dispatchMemory(request, context, defaultHost(api));
      } catch (error) {
        response = {
          id,
          ok: false,
          error: (error instanceof Error ? error.message : 'Memory request failed.').slice(0, 2000),
        };
      }
      await writeMemoryResponse(directory, id, response);
    },
  });
}
