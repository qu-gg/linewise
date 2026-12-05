import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import type { SessionNotification } from '@agentclientprotocol/sdk';
import type { OmpClient } from '../acp.js';
import { fixture, reset, view } from './vscode-fixture.js';

register(new URL('./vscode-loader.js', import.meta.url), import.meta.url);
const vscode = await import('vscode');
const { ChatView } = await import('../chat-view.js');
const { PerformanceDiagnostics } = await import('../perf-diagnostics.js');
const { applyNotification, sessionPresentation } = await import('../session-presentation.js');

beforeEach(reset);

function replaySession() {
  const turns = Array.from({ length: 500 }, (_, index) => ({
    id: `turn-${index}`,
    prompt: `Prompt ${index}`,
    status: 'completed' as const,
    startedAt: index,
    endedAt: index + 1,
    blocks: [
      {
        id: `answer-${index}`,
        kind: 'text' as const,
        text: `Answer ${index}: ${'content '.repeat(64)}`,
      },
      {
        id: `read-${index}`,
        kind: 'tool' as const,
        name: 'read',
        text: 'src/file.ts',
        status: 'completed',
      },
      {
        id: `grep-${index}`,
        kind: 'tool' as const,
        name: 'grep',
        text: 'SENTINEL',
        status: 'completed',
      },
    ],
  }));
  return {
    id: 'perf-session',
    root: '/',
    label: 'Perf',
    turns,
    changes: Array.from({ length: 200 }, (_, index) => ({
      id: `change-${index}`,
      sessionId: 'perf-session',
      path: `src/file-${index}.ts`,
      before: 'before\n',
      after: 'after\n',
      state: 'pending',
      updatedAt: index,
    })),
  };
}

test('deterministic 500-turn replay records bounded per-chunk performance samples', async () => {
  const session = replaySession();
  const current = session.turns.at(-1)!;
  const client = { sessionId: session.id, configOptions: [] } as unknown as OmpClient;
  const lines: string[] = [];
  const performance = new PerformanceDiagnostics(
    () => true,
    (line) => lines.push(line),
  );
  const chat = new ChatView(
    { subscriptions: [], extensionUri: vscode.Uri.file('/extension') },
    vscode.window.createOutputChannel('Perf'),
    () => ({ ...sessionPresentation(session), changes: session.changes }),
    async () => {},
    undefined,
    undefined,
    undefined,
    performance,
  );
  chat.resolve({ ...view, show: () => {} } as never);
  try {
    for (let index = 0; index < 200; index++) {
      const started = globalThis.performance.now();
      applyNotification(
        client,
        session,
        current,
        {
          sessionId: session.id,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'tick ' },
          },
        } satisfies SessionNotification,
        [],
        false,
      );
      performance.update(globalThis.performance.now() - started, index % 6);
      chat.publish();
    }
    const { samples, summary } = performance.snapshot();
    assert.equal(samples.length, 201);
    assert.equal(lines.length, 201);
    assert.ok(samples.every((sample) => sample.postBytes > 0));
    assert.ok(samples.every((sample) => Number.isFinite(sample.snapshotMs)));
    assert.ok(samples.every((sample) => Number.isFinite(sample.eventLoopLagMs)));
    assert.equal(summary.samples, 201);
    await chat.localAction({ v: 1, type: 'perfFrame', frameMs: 3 });
    assert.equal(performance.snapshot().samples.at(-1)!.frameMs, 3);
    assert.ok(summary.postBytes.p95 > 0);
    assert.ok(summary.postBytes.p95 <= 64 * 1024);
    assert.ok(samples.every((sample) => sample.postBytes <= 64 * 1024));
    const states = fixture.messages.filter(
      (message) => (message as { type?: string }).type === 'state',
    );
    assert.ok(states.length >= 200);
    const last = states.at(-1) as { state: { hiddenTurns: number; turns: unknown[] } };
    assert.equal(last.state.turns.length, 16);
    assert.equal(last.state.hiddenTurns, 484);
    await chat.localAction({ v: 1, type: 'loadOlder' });
    const loaded = fixture.messages.at(-1) as { state: { hiddenTurns: number; turns: unknown[] } };
    assert.equal(loaded.state.turns.length, 32);
    assert.equal(loaded.state.hiddenTurns, 468);
    for (let index = 0; index < 40; index++) await chat.localAction({ v: 1, type: 'loadOlder' });
    const capped = fixture.messages.at(-1) as {
      state: { hiddenTurns: number; turns: unknown[] };
    };
    assert.equal(capped.state.turns.length, 500);
    assert.equal(capped.state.hiddenTurns, 0);
  } finally {
    chat.dispose();
    performance.dispose();
  }
});

test('streamed patches omit attachments and resend only the changed block', async () => {
  const attachment = {
    id: 'attachment',
    label: 'Large',
    uri: 'file:///large.txt',
    text: 'x'.repeat(128 * 1024),
  };
  const session = {
    id: 'perf-session',
    root: '/',
    label: 'Perf',
    turns: [
      {
        id: 'turn-0',
        prompt: 'Prompt',
        status: 'running' as const,
        startedAt: 1,
        revision: 1,
        attachment,
        attachments: [attachment],
        blocks: [
          { id: 'first', kind: 'text' as const, text: 'stable block' },
          { id: 'answer', kind: 'text' as const, text: 'stream' },
        ],
      },
    ],
    changes: [],
  };
  const current = session.turns[0]!;
  const client = { sessionId: session.id, configOptions: [] } as unknown as OmpClient;
  const chat = new ChatView(
    { subscriptions: [], extensionUri: vscode.Uri.file('/extension') },
    vscode.window.createOutputChannel('Perf'),
    () => sessionPresentation(session),
    async () => {},
    undefined,
    undefined,
    undefined,
  );
  chat.resolve({ ...view, show: () => {} } as never);
  try {
    chat.publish();
    applyNotification(
      client,
      session,
      current,
      {
        sessionId: session.id,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'ed' },
        },
      } satisfies SessionNotification,
      [],
      false,
    );
    chat.publish();
    const patch = fixture.messages
      .filter((message) => (message as { type?: string }).type === 'statePatch')
      .at(-1) as { state: { turns: { blockPatches?: unknown[]; attachments?: unknown }[] } };
    assert.equal(patch.state.turns[0]!.attachments, undefined);
    assert.equal(patch.state.turns[0]!.blockPatches?.length, 1);
    assert.ok(JSON.stringify(patch).length < 20_000);
  } finally {
    chat.dispose();
  }
});
