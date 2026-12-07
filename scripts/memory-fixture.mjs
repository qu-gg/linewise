import { AssistantMessageEventStream } from '@oh-my-pi/pi-ai';
import { appendFileSync } from 'node:fs';

const evidence = process.env.VS_OMP_MEMORY_EVIDENCE;

function log(entry) {
  appendFileSync(evidence, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
}

function tool(name, args) {
  return {
    type: 'toolCall',
    id: `call_${name}_${Math.random().toString(36).slice(2)}`,
    name,
    arguments: args,
  };
}

function textOf(message) {
  return (message?.content ?? [])
    .filter((part) => part?.type === 'text')
    .map((part) => part.text)
    .join('\n');
}

function original() {
  return `START-MEM02 ${'x'.repeat(620)} TAIL-MEM02-ORIGINAL`;
}

function memoryId(texts) {
  return /\(id: ([^)]+)\)/.exec(texts[1] ?? '')?.[1];
}

const steps = [
  () => tool('retain', { items: [{ content: original(), context: 'MEM-02 probe' }] }),
  () => tool('recall', { query: 'MEM02PROBE START-MEM02' }),
  (texts) => {
    const id = memoryId(texts);
    log({
      stage: 'recall',
      id,
      previewLength: texts[1]?.length,
      clipped: texts[1]?.includes('…'),
      tail: texts[1]?.includes('TAIL-MEM02-ORIGINAL'),
    });
    if (!id) throw new Error('No memory id in recall output');
    return tool('read', { path: `memory://${id}` });
  },
  (texts) => {
    const text = texts[2] ?? '';
    log({ stage: 'full', length: text.length, tail: text.includes('TAIL-MEM02-ORIGINAL') });
    if (!text.includes('TAIL-MEM02-ORIGINAL')) throw new Error('Full row lost the tail');
    const body = text.slice(text.indexOf('\n---\n') + 5).trimEnd();
    return tool('memory_edit', {
      op: 'update',
      id: memoryId(texts),
      content: `${body}\nTAIL-MEM02-UPDATED`,
    });
  },
  (texts) => tool('read', { path: `memory://${memoryId(texts)}` }),
  (texts) => {
    log({ stage: 'updated', tail: (texts[4] ?? '').includes('TAIL-MEM02-UPDATED') });
    return tool('read', { path: 'memory://0000000000000000' });
  },
  (texts, replies) => {
    log({ stage: 'unknown-id', error: Boolean(replies[5].isError), text: texts[5] });
    return tool('read', { path: 'memory://root/MEMORY.md' });
  },
  (texts, replies) => {
    log({ stage: 'mnemopi-root', error: Boolean(replies[6].isError), text: texts[6] });
    return tool('read', { path: 'memory://' });
  },
  (texts, replies) => {
    log({ stage: 'malformed', error: Boolean(replies[7].isError), text: texts[7] });
    return null;
  },
];

function nextCall(context) {
  const userIndex = context.messages.findLastIndex((message) => message.role === 'user');
  if (!JSON.stringify(context.messages[userIndex] ?? {}).includes('MEM02_ROUNDTRIP')) return null;
  const replies = context.messages.slice(userIndex + 1).filter((m) => m.role === 'toolResult');
  const texts = replies.map(textOf);
  const failed = replies.findIndex((m) => m.isError);
  if (failed >= 0 && failed < 5) throw new Error(`MEM-02 step ${failed} failed: ${texts[failed]}`);
  return steps[replies.length]?.(texts, replies) ?? null;
}

export default function install(api) {
  api.registerProvider('mem02-fixture', {
    baseUrl: 'http://127.0.0.1:1',
    apiKey: 'fixture-only',
    api: 'mem02-fixture',
    streamSimple(model, context) {
      const stream = new AssistantMessageEventStream();
      const call = nextCall(context);
      const message = {
        role: 'assistant',
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: {
          input: 1,
          output: 1,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 2,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        content: call ? [call] : [{ type: 'text', text: 'MEM02_PASS' }],
        stopReason: call ? 'toolUse' : 'stop',
        timestamp: Date.now(),
      };
      stream.push({ type: 'start', partial: message });
      if (call) {
        stream.push({ type: 'toolcall_start', contentIndex: 0, partial: message });
        stream.push({
          type: 'toolcall_delta',
          contentIndex: 0,
          delta: JSON.stringify(call.arguments),
          partial: message,
        });
        stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall: call, partial: message });
      } else {
        stream.push({ type: 'text_start', contentIndex: 0, partial: message });
        stream.push({ type: 'text_delta', contentIndex: 0, delta: 'MEM02_PASS', partial: message });
        stream.push({ type: 'text_end', contentIndex: 0, content: 'MEM02_PASS', partial: message });
      }
      stream.push({ type: 'done', reason: message.stopReason, message });
      stream.end();
      return stream;
    },
    models: [
      {
        id: 'memory',
        name: 'MEM-02 fixture',
        reasoning: false,
        input: ['text'],
        contextWindow: 128000,
        maxTokens: 1024,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    ],
  });
}
