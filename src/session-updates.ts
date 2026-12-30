import type { SessionNotification } from '@agentclientprotocol/sdk';
import { randomUUID } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';
import { imageSchema } from './image-policy.js';
import { appendChunk } from './state.js';
import type { ChatBlock, Turn } from './state.js';
import { pauseTextStream } from './stream-metrics.js';

function bump(current: Turn): void {
  current.revision = (current.revision ?? 0) + 1;
}
const IMAGE_NOTE = 'Image omitted: unsupported, invalid, or larger than 512 KiB.';
export interface RetryEvent {
  type: 'start' | 'end';
  params: unknown;
}

function imageLabel(raw: string | null | undefined, fallback: string): string {
  return (
    (raw ?? '')
      .replace(/[\p{Cc}\p{Cf}]/gu, '')
      .trim()
      .slice(0, 200) || fallback
  );
}

function addImage(
  current: Turn,
  id: string,
  title: string,
  content: { mimeType: string; data: string },
): void {
  let block = current.blocks.find((candidate) => candidate.id === id && candidate.kind === 'image');
  if (!block) {
    block = {
      id,
      kind: 'image',
      text: '',
      title: imageLabel(title, 'Agent image'),
    };
    current.blocks.push(block);
  }
  block.title = imageLabel(title, block.title ?? 'Agent image');
  const parsed = imageSchema.safeParse({ mimeType: content.mimeType, data: content.data });
  if (parsed.success) {
    block.image = parsed.data;
    delete block.note;
  } else {
    delete block.image;
    block.note = IMAGE_NOTE;
  }
}

export function updateTurn(
  current: Turn,
  update: SessionNotification['update'],
  commands: readonly string[],
  model?: string,
): void {
  if (
    update.sessionUpdate === 'agent_message_chunk' ||
    update.sessionUpdate === 'agent_thought_chunk'
  ) {
    updateAgent(current, update, commands, model);
  } else if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
    pauseTextStream(current);
    updateTool(current, update);
  } else if (update.sessionUpdate === 'plan') {
    pauseTextStream(current);
    updatePlan(current, update);
  } else if (update.sessionUpdate === 'compaction_update') {
    pauseTextStream(current);
    updateCompaction(current, update);
  } else if (update.sessionUpdate === 'user_message_chunk') {
    pauseTextStream(current);
    updateNote(current, update);
  }
}

function updateAgent(
  current: Turn,
  update: Extract<
    SessionNotification['update'],
    { sessionUpdate: 'agent_message_chunk' | 'agent_thought_chunk' }
  >,
  commands: readonly string[],
  model?: string,
): void {
  const content = update.content;
  if (!content || typeof content !== 'object') return;
  if (content.type === 'text') {
    if (typeof content.text !== 'string') return;
    appendChunk(
      current,
      update.sessionUpdate === 'agent_thought_chunk' ? 'thought' : 'text',
      stripVTControlCharacters(content.text),
      update.messageId ?? undefined,
      { model: outputModel(current.prompt, commands, model) },
    );
  } else if (content.type === 'image') {
    if (typeof content.mimeType !== 'string' || typeof content.data !== 'string') return;
    pauseTextStream(current);
    addImage(
      current,
      `image:agent:${update.messageId ?? randomUUID()}`,
      update.sessionUpdate === 'agent_thought_chunk' ? 'Thought image' : 'Agent image',
      content,
    );
    bump(current);
  }
}

function outputModel(prompt: string, commands: readonly string[], model?: string) {
  const command = prompt.trim().split(/\s+/)[0] ?? '';
  return command.startsWith('/') && commands.includes(command.slice(1)) ? undefined : model;
}

function updatePlan(
  current: Turn,
  update: Extract<SessionNotification['update'], { sessionUpdate: 'plan' }>,
) {
  if (!Array.isArray(update.entries)) return;
  if (
    !update.entries.every(
      (entry) =>
        entry &&
        typeof entry.content === 'string' &&
        ['pending', 'in_progress', 'completed'].includes(entry.status),
    )
  )
    return;
  const entries = update.entries
    .slice(0, 100)
    .map(({ content, status }) => ({ content: content.slice(0, 2048), status }));
  const block: ChatBlock = {
    id: 'plan',
    kind: 'plan',
    text: entries.map((entry) => `${entry.status}: ${entry.content}`).join('\n'),
    entries,
  };
  const previous = current.blocks.findIndex((candidate) => candidate.id === 'plan');
  if (previous < 0) current.blocks.push(block);
  else current.blocks[previous] = block;
  bump(current);
}

function updateCompaction(
  current: Turn,
  update: Extract<SessionNotification['update'], { sessionUpdate: 'compaction_update' }>,
) {
  if (typeof update.compactionId !== 'string') return;
  if (update.error !== undefined && typeof update.error !== 'string') return;
  if (update.status !== undefined && typeof update.status !== 'string') return;
  if (
    update.summary !== undefined &&
    (!Array.isArray(update.summary) ||
      !update.summary.every(
        (item) => item && typeof item === 'object' && typeof item.type === 'string',
      ))
  )
    return;
  const summary = (update.summary ?? [])
    .flatMap((item) => (item.type === 'text' && typeof item.text === 'string' ? [item.text] : []))
    .join('\n')
    .slice(0, 16_000);
  const id = `compaction:${update.compactionId}`;
  const block: ChatBlock = {
    id,
    kind: 'compaction',
    text:
      update.error ??
      summary ??
      (update.status === 'completed' ? 'Context compacted.' : 'Compacting context...'),
    title: 'Context compaction',
    status: update.status,
  };
  const previous = current.blocks.findIndex((candidate) => candidate.id === id);
  if (previous < 0) current.blocks.push(block);
  else current.blocks[previous] = block;
  current.revision = (current.revision ?? 0) + 1;
}

function ensureToolBlock(current: Turn, id: string): ChatBlock {
  const found = current.blocks.find((candidate) => candidate.id === id);
  if (found) return found;
  const block = { id, kind: 'tool' as const, text: '', receivedAt: Date.now() };
  current.blocks.push(block);
  return block;
}

function updateToolContent(
  current: Turn,
  block: ChatBlock,
  update: Extract<
    SessionNotification['update'],
    { sessionUpdate: 'tool_call' | 'tool_call_update' }
  >,
): void {
  if (!Array.isArray(update.content)) return;
  const text = update.content
    .flatMap((item) => {
      if (!item || typeof item !== 'object' || item.type !== 'content') return [];
      const content = item.content;
      if (!content || typeof content !== 'object') return [];
      return content.type === 'text' && typeof content.text === 'string' ? [content.text] : [];
    })
    .join('\n')
    .slice(0, 16_000);
  if (text) block.text = text;
  for (const item of update.content) {
    if (!item || typeof item !== 'object' || item.type !== 'content') continue;
    const content = item.content;
    if (!content || typeof content !== 'object') continue;
    if (content.type !== 'image' || typeof content.mimeType !== 'string') continue;
    addImage(
      current,
      `image:tool:${update.toolCallId}`,
      typeof update.title === 'string'
        ? update.title
        : typeof update.name === 'string'
          ? update.name
          : 'Tool result',
      content,
    );
    break;
  }
}

function updateTool(
  current: Turn,
  update: Extract<
    SessionNotification['update'],
    { sessionUpdate: 'tool_call' | 'tool_call_update' }
  >,
) {
  if (!update || typeof update !== 'object' || typeof update.toolCallId !== 'string') return;
  if (
    update.content !== undefined &&
    (!Array.isArray(update.content) ||
      !update.content.every((item) => item && typeof item === 'object'))
  )
    return;
  const block = ensureToolBlock(current, update.toolCallId);
  block.title =
    (typeof update.title === 'string' && update.title) ||
    block.title ||
    (typeof update.name === 'string' && update.name) ||
    'Tool';
  block.status =
    (typeof update.status === 'string' && update.status) || block.status || 'in_progress';
  block.toolKind = (typeof update.kind === 'string' && update.kind) || block.toolKind;
  toolInput(block, update.rawInput, typeof update.name === 'string' ? update.name : undefined);
  updateToolMetadata(block, update);
  updateToolContent(current, block, update);
  bump(current);
}

const shellControls = new Set(['output', 'stop', 'wait', 'reveal', 'takeover']);

function shellControlLabel(input: Record<string, unknown>): string | undefined {
  if (typeof input.action !== 'string' || !shellControls.has(input.action)) return undefined;
  const job = typeof input.jobId === 'string' ? input.jobId.slice(0, 8) : '';
  return `${input.action} job${job ? ` ${job}` : ''}`;
}

function toolInput(block: ChatBlock, input: unknown, name?: string | null) {
  block.toolName = name?.slice(0, 100) ?? block.toolName;
  if (typeof input === 'object' && input !== null) {
    if ('command' in input && typeof input.command === 'string')
      block.command = input.command.slice(0, 16_000);
    else {
      const label = shellControlLabel(input as Record<string, unknown>);
      if (label) block.command = label;
    }
  }
  if (input !== undefined) {
    try {
      block.input = JSON.stringify(input, null, 2).slice(0, 16_000);
    } catch {
      block.input = undefined;
    }
  }
}

export function applyToolInput(current: Turn, toolCallId: string, input: unknown): void {
  if (!toolCallId || input === undefined) return;
  const block = ensureToolBlock(current, toolCallId);
  toolInput(block, input);
  bump(current);
}

function updateNote(
  current: Turn,
  update: Extract<SessionNotification['update'], { sessionUpdate: 'user_message_chunk' }>,
): void {
  const content = update.content;
  if (!content || typeof content !== 'object' || content.type !== 'text') return;
  if (typeof content.text !== 'string') return;
  const text = stripVTControlCharacters(content.text).slice(0, 16_000);
  if (!text) return;
  const id = `note:${update.messageId ?? randomUUID()}`;
  let block = current.blocks.find((candidate) => candidate.id === id && candidate.kind === 'note');
  if (!block) {
    block = { id, kind: 'note', text: '', title: 'Note' };
    current.blocks.push(block);
  }
  block.text = (block.text + text).slice(0, 32_000);
  bump(current);
}

function retryParams(event: RetryEvent): Record<string, unknown> {
  if (!event.params || typeof event.params !== 'object') return {};
  return event.params as Record<string, unknown>;
}

function retryBlock(current: Turn): ChatBlock | undefined {
  return current.blocks.find((candidate) => candidate.id === 'retry');
}

function retryTarget(current: Turn, block: ChatBlock | undefined): ChatBlock {
  if (block) return block;
  const target: ChatBlock = { id: 'retry', kind: 'note', text: '', title: 'Retry' };
  current.blocks.push(target);
  return target;
}

function retryEnd(
  current: Turn,
  block: ChatBlock | undefined,
  params: Record<string, unknown>,
): void {
  if (params.success === true) {
    if (!block) return;
    current.blocks = current.blocks.filter((candidate) => candidate.id !== 'retry');
    bump(current);
    return;
  }
  const target = retryTarget(current, block);
  const error = typeof params.finalError === 'string' ? params.finalError.slice(0, 2000) : '';
  target.title = 'Retry failed';
  target.status = 'failed';
  target.text = error ? `Retry failed: ${error}` : 'Retry failed.';
  bump(current);
}

function retryStart(
  current: Turn,
  block: ChatBlock | undefined,
  params: Record<string, unknown>,
): void {
  const target = retryTarget(current, block);
  const attempt = typeof params.attempt === 'number' ? params.attempt : undefined;
  const maxAttempts = typeof params.maxAttempts === 'number' ? params.maxAttempts : undefined;
  const delay = typeof params.delayMs === 'number' ? params.delayMs : undefined;
  const error = typeof params.errorMessage === 'string' ? params.errorMessage.slice(0, 2000) : '';
  target.title = 'Retry';
  target.status = 'in_progress';
  const attemptText =
    attempt !== undefined && maxAttempts !== undefined
      ? ` (attempt ${attempt}/${maxAttempts})`
      : '';
  const delayText = delay !== undefined ? ` in ${Math.max(0, Math.round(delay / 100) / 10)}s` : '';
  target.text = `Retrying${attemptText}${delayText}${error ? `: ${error}` : '...'}`;
  bump(current);
}

export function updateRetry(current: Turn, event: RetryEvent): void {
  const params = retryParams(event);
  const block = retryBlock(current);
  if (event.type === 'end') retryEnd(current, block, params);
  else retryStart(current, block, params);
}

function toolIntent(meta: unknown): string | undefined {
  if (!meta || typeof meta !== 'object') return undefined;
  const value = (meta as Record<string, unknown>).intent;
  if (typeof value !== 'string') return undefined;
  const intent = value
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
  return intent || undefined;
}

function locationLine(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) return undefined;
  return value;
}

function locationEntry(raw: unknown): ChatBlock['location'] {
  if (!raw || typeof raw !== 'object') return undefined;
  const location = raw as Record<string, unknown>;
  if (typeof location.path !== 'string' || !location.path) return undefined;
  const line = locationLine(location.line);
  return {
    path: location.path.slice(0, 4096),
    ...(line === undefined ? {} : { line }),
  };
}

function toolLocation(locations: unknown): ChatBlock['location'] {
  if (!Array.isArray(locations)) return undefined;
  for (const raw of locations) {
    const entry = locationEntry(raw);
    if (entry) return entry;
  }
  return undefined;
}

function updateToolMetadata(
  block: ChatBlock,
  update: Extract<
    SessionNotification['update'],
    { sessionUpdate: 'tool_call' | 'tool_call_update' }
  >,
): void {
  const intent = toolIntent(update._meta);
  if (intent) block.intent = intent;
  const location = toolLocation(update.locations);
  if (location) block.location = location;
}
