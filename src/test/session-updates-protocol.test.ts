import assert from 'node:assert/strict';
import test from 'node:test';
import { updateRetry, updateTurn } from '../session-updates.js';
import type { Turn } from '../state.js';

function turn(): Turn {
  return { id: 'turn', prompt: 'test', startedAt: 1, status: 'running', blocks: [] };
}

test('displayed user notes are bounded and append under one message id', () => {
  const current = turn();
  updateTurn(
    current,
    {
      sessionUpdate: 'user_message_chunk',
      messageId: 'note-1',
      content: { type: 'text', text: 'First ' },
    },
    [],
  );
  updateTurn(
    current,
    {
      sessionUpdate: 'user_message_chunk',
      messageId: 'note-1',
      content: { type: 'text', text: 'second' },
    },
    [],
  );
  assert.equal(current.blocks[0]!.kind, 'note');
  assert.equal(current.blocks[0]!.text, 'First second');
  assert.equal(current.blocks[0]!.title, 'Note');
  updateTurn(
    current,
    {
      sessionUpdate: 'user_message_chunk',
      content: { type: 'image', mimeType: 'image/png', data: 'x' },
    },
    [],
  );
  updateTurn(
    current,
    { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '' } },
    [],
  );
  assert.equal(current.blocks.length, 1);
});

test('retry notifications update in place and clear on success', () => {
  const current = turn();
  updateRetry(current, { type: 'end', params: { success: true } });
  assert.equal(current.blocks.length, 0);
  updateRetry(current, {
    type: 'start',
    params: { attempt: 2, maxAttempts: 5, delayMs: 1250, errorMessage: 'busy' },
  });
  assert.equal(current.blocks[0]!.kind, 'note');
  assert.match(current.blocks[0]!.text, /attempt 2\/5/);
  assert.match(current.blocks[0]!.text, /busy/);
  assert.equal(current.blocks[0]!.status, 'in_progress');
  updateRetry(current, { type: 'start', params: null });
  assert.equal(current.blocks[0]!.text, 'Retrying...');
  updateRetry(current, { type: 'end', params: { success: true } });
  assert.equal(current.blocks.length, 0);
  updateRetry(current, { type: 'end', params: { success: false, finalError: 'limit' } });
  assert.equal(current.blocks[0]!.title, 'Retry failed');
  assert.equal(current.blocks[0]!.status, 'failed');
  assert.equal(current.blocks[0]!.text, 'Retry failed: limit');
  updateRetry(current, { type: 'end', params: { success: false } });
  assert.equal(current.blocks[0]!.text, 'Retry failed.');
});

test('tool intent and location metadata are persisted from ACP updates', () => {
  const current = turn();
  updateTurn(
    current,
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'tool',
      title: 'Edit',
      _meta: { intent: '  Change\tline  ' },
      locations: [{ path: '/workspace/file.ts', line: 4 }, { path: '/workspace/ignored.ts' }],
    } as never,
    [],
  );
  assert.equal(current.blocks[0]!.intent, 'Change line');
  assert.deepEqual(current.blocks[0]!.location, { path: '/workspace/file.ts', line: 4 });
  updateTurn(
    current,
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tool',
      _meta: { intent: '   ' },
      locations: [{ path: '' }, { path: '/workspace/other.ts' }],
    } as never,
    [],
  );
  assert.equal(current.blocks[0]!.intent, 'Change line');
  assert.deepEqual(current.blocks[0]!.location, { path: '/workspace/other.ts' });
  updateTurn(
    current,
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tool',
      _meta: null,
      locations: null,
    } as never,
    [],
  );
  updateTurn(
    current,
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tool',
      locations: [null, { path: '' }],
    } as never,
    [],
  );
});
