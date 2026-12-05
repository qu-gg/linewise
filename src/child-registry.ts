import { readFileSync, watch, type FSWatcher } from 'node:fs';
import { mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

const MAX_CHILDREN = 8;
const MAX_TRANSCRIPT = 32;
const MAX_TEXT = 4000;

const childEvent = z
  .object({
    version: z.literal(1),
    at: z.number().finite().nonnegative(),
    kind: z.enum(['start', 'text', 'tool', 'tool-result', 'done']),
    childId: z.string().min(1).max(200),
    taskId: z.string().min(1).max(200).optional(),
    parentId: z.string().max(200).optional(),
    agent: z.string().max(64).optional(),
    name: z.string().max(64).optional(),
    depth: z.number().int().nonnegative().optional(),
    text: z.string().max(MAX_TEXT).optional(),
    toolName: z.string().max(100).optional(),
    status: z.enum(['running', 'completed', 'failed', 'stopped']).optional(),
  })
  .strict();
type ChildEvent = z.infer<typeof childEvent>;

export const childTranscript = z
  .object({
    kind: z.enum(['text', 'tool']),
    text: z.string().max(MAX_TEXT),
    name: z.string().max(100).optional(),
    status: z.enum(['running', 'completed', 'failed', 'stopped']).optional(),
  })
  .strict();
export const childEntry = z
  .object({
    id: z.string().min(1).max(200),
    taskId: z.string().min(1).max(200).optional(),
    agent: z.string().max(64).optional(),
    name: z.string().max(64).optional(),
    depth: z.number().int().nonnegative().optional(),
    status: z.enum(['running', 'completed', 'failed', 'stopped']),
    transcript: z.array(childTranscript).max(MAX_TRANSCRIPT),
  })
  .strict();
export type ChildEntry = z.infer<typeof childEntry>;

function trim(text: string | undefined): string | undefined {
  if (!text) return;
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text;
}

function applyMeta(entry: ChildEntry, event: ChildEvent): void {
  if (event.agent) entry.agent = event.agent;
  if (event.name) entry.name = event.name;
  if (event.depth !== undefined) entry.depth = event.depth;
  if (event.taskId) entry.taskId = event.taskId;
  if (event.status) entry.status = event.status;
}

function appendEvent(entry: ChildEntry, event: ChildEvent): void {
  if (event.kind === 'text' && event.text)
    entry.transcript.push({ kind: 'text', text: trim(event.text)! });
  if (event.kind === 'tool')
    entry.transcript.push({
      kind: 'tool',
      name: event.toolName,
      text: trim(event.text) ?? event.toolName ?? 'tool',
      status: 'running',
    });
  if (event.kind === 'tool-result' && entry.transcript.length) {
    const last = entry.transcript.at(-1)!;
    if (last.kind === 'tool') last.status = event.status ?? 'completed';
  }
}

function addEvent(entry: ChildEntry, event: ChildEvent): void {
  applyMeta(entry, event);
  appendEvent(entry, event);
  while (entry.transcript.length > MAX_TRANSCRIPT) entry.transcript.shift();
}

function apply(events: readonly ChildEvent[]): ChildEntry[] {
  const children = new Map<string, ChildEntry>();
  const byTask = new Map<string, ChildEntry>();
  for (const event of events) {
    let entry =
      children.get(event.childId) ?? (event.taskId ? byTask.get(event.taskId) : undefined);
    if (!entry) {
      if (children.size >= MAX_CHILDREN) continue;
      entry = {
        id: event.childId,
        taskId: event.taskId,
        agent: event.agent,
        name: event.name,
        depth: event.depth,
        status: 'running',
        transcript: [],
      };
      children.set(entry.id, entry);
    }
    addEvent(entry, event);
    if (entry.taskId) byTask.set(entry.taskId, entry);
  }
  return [...children.values()];
}

export class ChildRegistry {
  private readonly file: string;
  private watcher: FSWatcher | undefined;
  private events: ChildEvent[] = [];
  private active = true;

  constructor(
    private readonly directory: string,
    private readonly update: (children: ChildEntry[]) => void,
  ) {
    this.file = path.join(directory, 'children.jsonl');
  }

  async start(): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await rm(this.file, { force: true });
    this.watcher = watch(this.directory, (_event, name) => {
      if (name === 'children.jsonl') void this.reload();
    });
    this.watcher.on('error', () => this.stop());
  }

  stop(): void {
    this.active = false;
    this.watcher?.close();
    this.watcher = undefined;
  }

  has(childId: string): boolean {
    if (this.events.some((event) => event.childId === childId)) return true;
    try {
      const text = readFileSync(this.file, 'utf8');
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try {
          this.events.push(childEvent.parse(JSON.parse(line)));
        } catch {
          // Ignore a partial final line or an unknown child event.
        }
      }
    } catch {
      // The child event file is optional until the guard records a child.
    }
    if (this.events.length > MAX_CHILDREN * MAX_TRANSCRIPT * 2)
      this.events = this.events.slice(-MAX_CHILDREN * MAX_TRANSCRIPT * 2);
    return this.events.some((event) => event.childId === childId);
  }

  snapshot(): ChildEntry[] {
    return apply(this.events);
  }

  /**
   * Capture the final roster before the parent prompt retires. Re-reads the
   * file so a status event that landed after the last watch notification is
   * not lost, and marks any child still running as stopped: a child cannot
   * outlive the parent turn.
   */
  retire(): ChildEntry[] {
    this.stop();
    try {
      this.events = this.parse(readFileSync(this.file, 'utf8'));
    } catch {
      // The child event file is optional when no child was recorded.
    }
    const children = this.snapshot();
    for (const child of children) if (child.status === 'running') child.status = 'stopped';
    return children;
  }

  private parse(text: string): ChildEvent[] {
    const events: ChildEvent[] = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        events.push(childEvent.parse(JSON.parse(line)));
      } catch {
        // Ignore a partial final line or an unknown child event.
      }
    }
    return events.slice(-MAX_CHILDREN * MAX_TRANSCRIPT * 2);
  }

  private async reload(): Promise<void> {
    if (!this.active) return;
    let text: string;
    try {
      text = await readFile(this.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      this.stop();
      return;
    }
    if (!this.active) return;
    this.events = this.parse(text);
    this.update(this.snapshot());
  }
}
