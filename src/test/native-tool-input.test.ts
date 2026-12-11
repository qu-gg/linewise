import test from 'node:test';
import assert from 'node:assert/strict';
import { emitToolInput } from '../native-tool-input.js';

function collect() {
  const published = new Set<string>();
  const seen: { turnId: string; toolCallId: string; input: unknown }[] = [];
  const emit = (turnId: string, toolCallId: string, input: unknown) =>
    seen.push({ turnId, toolCallId, input });
  return { published, seen, emit };
}

test('shell input is published once per tool call', () => {
  const { published, seen, emit } = collect();
  const mutation = {
    op: 'shell' as const,
    request: { action: 'run' as const, command: 'echo hi' },
  };
  emitToolInput('turn', published, 'call', mutation, undefined, emit);
  emitToolInput('turn', published, 'call', mutation, undefined, emit);
  assert.deepEqual(seen, [{ turnId: 'turn', toolCallId: 'call', input: { command: 'echo hi' } }]);
});

test('subagent and unidentified calls never publish', () => {
  const { published, seen, emit } = collect();
  const mutation = { op: 'browser' as const, request: { action: 'pages' as const } };
  emitToolInput(undefined, published, 'call', mutation, undefined, emit);
  emitToolInput('turn', published, undefined, mutation, undefined, emit);
  emitToolInput('turn', published, 'call', mutation, { sessionId: 'child', agent: 'sub' }, emit);
  assert.deepEqual(seen, []);
  assert.equal(published.size, 0);
});

test('notebook input omits source and the call budget is bounded', () => {
  const { published, seen, emit } = collect();
  const notebook = {
    op: 'notebook_edit' as const,
    request: { path: 'notes.ipynb', cell: 2, expectedSource: 'before', source: 'after' },
  };
  emitToolInput('turn', published, 'notebook', notebook, undefined, emit);
  assert.deepEqual(seen, [
    { turnId: 'turn', toolCallId: 'notebook', input: { path: 'notes.ipynb', cell: 2 } },
  ]);
  for (let index = 0; index < 512; index++)
    emitToolInput(
      'turn',
      published,
      `call-${index}`,
      { op: 'browser', request: { action: 'pages' } },
      undefined,
      emit,
    );
  emitToolInput(
    'turn',
    published,
    'overflow',
    { op: 'browser', request: { action: 'pages' } },
    undefined,
    emit,
  );
  assert.equal(seen.length, 512);
});
