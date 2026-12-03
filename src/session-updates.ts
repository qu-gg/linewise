import type { SessionNotification } from '@agentclientprotocol/sdk';
import { randomUUID } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';
import { imageSchema } from './image-policy.js';
import { appendChunk } from './state.js';
import type { ChatBlock, Turn } from './state.js';
import { pauseTextStream } from './stream-metrics.js';

const IMAGE_NOTE = 'Image omitted: unsupported, invalid, or larger than 512 KiB.';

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
  if (update.content.type === 'text') {
    appendChunk(
      current,
      update.sessionUpdate === 'agent_thought_chunk' ? 'thought' : 'text',
      stripVTControlCharacters(update.content.text),
      update.messageId ?? undefined,
      { model: outputModel(current.prompt, commands, model) },
    );
  } else if (update.content.type === 'image') {
    pauseTextStream(current);
    addImage(
      current,
      `image:agent:${update.messageId ?? randomUUID()}`,
      update.sessionUpdate === 'agent_thought_chunk' ? 'Thought image' : 'Agent image',
      update.content,
    );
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
}

function updateCompaction(
  current: Turn,
  update: Extract<SessionNotification['update'], { sessionUpdate: 'compaction_update' }>,
) {
  const summary = (update.summary ?? [])
    .flatMap((item) => (item.type === 'text' ? [item.text] : []))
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
  const block = { id, kind: 'tool' as const, text: '' };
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
  if (!update.content) return;
  const text = update.content
    .flatMap((item) =>
      item.type === 'content' && item.content.type === 'text' ? [item.content.text] : [],
    )
    .join('\n')
    .slice(0, 16_000);
  if (text) block.text = text;
  for (const item of update.content) {
    if (item.type !== 'content' || item.content.type !== 'image') continue;
    addImage(
      current,
      `image:tool:${update.toolCallId}`,
      update.title ?? update.name ?? 'Tool result',
      item.content,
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
  const block = ensureToolBlock(current, update.toolCallId);
  block.title = update.title ?? block.title ?? update.name ?? 'Tool';
  block.status = update.status ?? block.status ?? 'in_progress';
  block.toolKind = update.kind ?? block.toolKind;
  toolInput(block, update.rawInput, update.name);
  updateToolContent(current, block, update);
}

function toolInput(block: ChatBlock, input: unknown, name?: string | null) {
  block.toolName = name?.slice(0, 100) ?? block.toolName;
  if (
    typeof input === 'object' &&
    input !== null &&
    'command' in input &&
    typeof input.command === 'string'
  )
    block.command = input.command.slice(0, 16_000);
  if (input !== undefined) block.input = JSON.stringify(input, null, 2).slice(0, 16_000);
}
