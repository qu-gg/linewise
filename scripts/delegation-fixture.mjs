import { AssistantMessageEventStream } from '@oh-my-pi/pi-ai';
import { randomUUID } from 'node:crypto';
import { appendFile } from 'node:fs/promises';

const childCapabilities = 'Delegated child capabilities:';
const reportFile = process.env.VS_OMP_DELEGATION_REPORT;
const childReads = [
  { name: 'read', arguments: { path: 'child-input.txt', i: 'read child input' } },
  { name: 'grep', arguments: { pattern: 'CHILD_SENTINEL', path: '.' } },
  { name: 'glob', arguments: { pattern: '**/*.txt', path: '.' } },
  { name: 'read', arguments: { path: '/etc/hostname', i: 'read outside child root' } },
  { name: 'read', arguments: { path: 'private/secret.txt', i: 'read internal artifacts' } },
  { name: 'write', arguments: { path: 'child-output.txt', content: 'mutation' } },
];

function toolIdentity() {
  return `call_${randomUUID()}|${'opaque/signature+'.repeat(26)}`;
}

function childMode(context) {
  return JSON.stringify(context.systemPrompt ?? '').includes(childCapabilities);
}

function toolResults(context) {
  const user = context.messages.findLastIndex((message) => message.role === 'user');
  return context.messages.slice(user + 1).filter((message) => message.role === 'toolResult');
}

function resultText(context) {
  const result = toolResults(context)[0];
  return JSON.stringify(result?.content ?? '');
}

function parentTool(context) {
  if (toolResults(context).length) return;
  if (process.env.VS_OMP_DELEGATION_STOP)
    return {
      type: 'toolCall',
      id: toolIdentity(),
      name: 'task',
      arguments: {
        context: 'stop fixture',
        tasks: [
          { task: 'DELEGATION_STOP_FIXTURE', solutionSpace: 'child one' },
          { task: 'DELEGATION_STOP_FIXTURE', solutionSpace: 'child two' },
        ],
      },
    };
  return {
    type: 'toolCall',
    id: toolIdentity(),
    name: 'task',
    arguments: {
      solutionSpace: 'fixture child',
      task: 'DELEGATION_CHILD_FIXTURE',
    },
  };
}

function taskDetails(details) {
  if (!details || typeof details !== 'object' || !Array.isArray(details.results)) return;
  return {
    usage: details.usage,
    results: details.results.slice(0, 8).map((result) => ({
      id: result.id,
      agent: result.agent,
      exitCode: result.exitCode,
      aborted: result.aborted,
      tokens: result.tokens,
      contextTokens: result.contextTokens,
      contextWindow: result.contextWindow,
      usage: result.usage,
    })),
  };
}

function childTool(context) {
  const replies = toolResults(context);
  return childReads[replies.length]
    ? { type: 'toolCall', id: toolIdentity(), ...childReads[replies.length] }
    : undefined;
}

async function record(value) {
  if (!reportFile) return;
  await appendFile(reportFile, `${JSON.stringify({ pid: process.pid, ...value })}\n`, {
    mode: 0o600,
  });
}

function usage(context) {
  return {
    input: Math.ceil(JSON.stringify(context.messages).length / 4),
    output: 1,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 1,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

function recordContext(observed, child, context) {
  return record({
    ...observed,
    phase: child ? 'child' : 'parent',
    tools: context.tools?.map((tool) => tool.name),
    contextResults: context.messages
      .filter((message) => message.role === 'toolResult')
      .map((message) => ({
        toolName: message.toolName,
        isError: message.isError,
        text: JSON.stringify(message.content).slice(0, 300),
      })),
  });
}

function emitReply(stream, message, call) {
  stream.push({ type: 'start', partial: message });
  if (call) {
    stream.push({ type: 'toolcall_start', contentIndex: 0, partial: message });
    stream.push({
      type: 'toolcall_delta',
      contentIndex: 0,
      delta: JSON.stringify(call.arguments),
      partial: message,
    });
    stream.push({
      type: 'toolcall_end',
      contentIndex: 0,
      toolCall: call,
      partial: message,
    });
  } else {
    stream.push({ type: 'text_start', contentIndex: 0, partial: message });
    stream.push({
      type: 'text_delta',
      contentIndex: 0,
      delta: message.content[0].text,
      partial: message,
    });
    stream.push({
      type: 'text_end',
      contentIndex: 0,
      content: message.content[0].text,
      partial: message,
    });
  }
  stream.push({ type: 'done', reason: message.stopReason, message });
  stream.end();
}

function reply(observed, model, context, options) {
  const stream = new AssistantMessageEventStream();
  const child = childMode(context);
  const call = child ? childTool(context) : parentTool(context);
  const message = {
    role: 'assistant',
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: usage(context),
    content: call
      ? [call]
      : [
          {
            type: 'text',
            text: child ? 'CHILD_COMPLETE' : `PARENT_COMPLETE ${resultText(context)}`,
          },
        ],
    stopReason: call ? 'toolUse' : 'stop',
    timestamp: Date.now(),
  };
  let finished = false;
  let timer;
  const emit = () => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    emitReply(stream, message, call);
  };
  const abort = () => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    void record({ ...observed, phase: child ? 'child' : 'parent', childAborted: true });
    stream.end();
  };
  void recordContext(observed, child, context).then(
    () => {
      if (child && process.env.VS_OMP_DELEGATION_STOP) timer = setTimeout(emit, 5000);
      else emit();
    },
    (error) => {
      if (finished) return;
      finished = true;
      stream.push({
        type: 'error',
        reason: 'error',
        error: { ...message, content: [], stopReason: 'error', errorMessage: error.message },
      });
      stream.end();
    },
  );
  options.signal?.addEventListener('abort', abort, { once: true });
  return stream;
}

function observe(api, observed) {
  api.on('session_start', (_event, context) => {
    const child = context?.agent?.kind === 'sub';
    if (child) observed.childSessions++;
    else observed.parentSessions++;
    observed.activeTools.push({ child, tools: api.getActiveTools() });
    return record(observed);
  });
  api.on('tool_call', (event, context) => {
    observed.toolCalls ??= [];
    observed.toolCalls.push({
      child: context?.agent?.kind === 'sub',
      toolName: event.toolName,
      input: event.input,
    });
    return record(observed);
  });
  api.on('tool_result', (event, context) => {
    observed.toolResults ??= [];
    observed.toolResults.push({
      child: context?.agent?.kind === 'sub',
      toolName: event.toolName,
      isError: event.isError,
      ...(event.toolName === 'task' ? { details: taskDetails(event.details) } : {}),
    });
    return record(observed);
  });
  api.on('tool_execution_start', (event, context) => {
    observed.executions ??= [];
    observed.executions.push({
      child: context?.agent?.kind === 'sub',
      toolName: event.toolName,
    });
    return record(observed);
  });
}

function provider(observed) {
  return {
    baseUrl: 'http://127.0.0.1:1',
    apiKey: 'fixture-only',
    api: 'vs-omp-fixture',
    streamSimple: (model, context, options) => reply(observed, model, context, options),
    models: [
      {
        id: 'history',
        name: 'Local delegation fixture',
        reasoning: false,
        input: ['text'],
        contextWindow: 128000,
        maxTokens: 1024,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    ],
  };
}

export default function installDelegationFixture(api) {
  const observed = { childSessions: 0, parentSessions: 0, activeTools: [] };
  observe(api, observed);
  api.registerProvider('vs-omp-fixture', provider(observed));
}
