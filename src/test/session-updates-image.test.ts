import test from 'node:test';
import assert from 'node:assert/strict';
import type { SessionNotification } from '@agentclientprotocol/sdk';
import { updateTurn } from '../session-updates.js';
import type { Turn } from '../state.js';

const png = { mimeType: 'image/png', data: 'iVBORw0KGgoBAgM=' };

function turn(): Turn {
  return { id: 'turn', prompt: 'test', startedAt: 1, status: 'running', blocks: [] };
}

function update(current: Turn, value: SessionNotification['update']): void {
  updateTurn(current, value, []);
}

test('agent image chunks produce one persisted image block and preserve surrounding text', () => {
  const current = turn();
  update(current, {
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'Before' },
  });
  update(current, {
    sessionUpdate: 'agent_message_chunk',
    messageId: 'image-message',
    content: { ...png, type: 'image', uri: 'https://example.com/ignored.png' },
  });
  update(current, {
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'After' },
  });
  assert.deepEqual(
    current.blocks.map((block) => block.kind),
    ['text', 'image', 'text'],
  );
  const image = current.blocks[1]!;
  assert.equal(image.id, 'image:agent:image-message');
  assert.equal(image.title, 'Agent image');
  assert.deepEqual(image.image, png);
  assert.equal(image.note, undefined);
  assert.equal(current.blocks[0]!.text, 'Before');
  assert.equal(current.blocks[2]!.text, 'After');

  update(current, {
    sessionUpdate: 'agent_message_chunk',
    messageId: 'image-message',
    content: { ...png, type: 'image' },
  });
  assert.equal(current.blocks.filter((block) => block.kind === 'image').length, 1);
});

test('thought images are labeled without changing their content', () => {
  const current = turn();
  update(current, {
    sessionUpdate: 'agent_thought_chunk',
    messageId: 'thought-image',
    content: { ...png, type: 'image' },
  });
  assert.equal(current.blocks[0]!.kind, 'image');
  assert.equal(current.blocks[0]!.title, 'Thought image');
  assert.deepEqual(current.blocks[0]!.image, png);
});

test('invalid agent images leave a bounded note and never throw', () => {
  const current = turn();
  update(current, {
    sessionUpdate: 'agent_message_chunk',
    messageId: 'bad-image',
    content: {
      type: 'image',
      mimeType: 'image/svg+xml',
      data: 'PHN2ZyBvbmxvYWQ9YmFkKCk+',
    },
  });
  const image = current.blocks[0]!;
  assert.equal(image.kind, 'image');
  assert.equal(image.image, undefined);
  assert.match(image.note ?? '', /Image omitted/);
  assert.doesNotMatch(image.note ?? '', /PHN2Zy|base64/i);
});

test('tool result images are persisted beside text output and deduplicated', () => {
  const current = turn();
  update(current, {
    sessionUpdate: 'tool_call',
    toolCallId: 'tool',
    title: 'Capture screenshot',
    kind: 'read',
    status: 'in_progress',
  });
  const content = [
    { type: 'content' as const, content: { type: 'text' as const, text: 'tool output' } },
    { type: 'content' as const, content: { ...png, type: 'image' as const } },
  ];
  update(current, {
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tool',
    title: 'Capture screenshot',
    status: 'completed',
    content,
  });
  const tool = current.blocks.find((block) => block.kind === 'tool');
  assert.equal(tool?.text, 'tool output');
  const images = current.blocks.filter((block) => block.kind === 'image');
  assert.equal(images.length, 1);
  assert.equal(images[0]!.id, 'image:tool:tool');
  assert.equal(images[0]!.title, 'Capture screenshot');
  assert.deepEqual(images[0]!.image, png);

  update(current, {
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tool',
    status: 'completed',
    content: [{ type: 'content', content: { ...png, type: 'image' } }],
  });
  assert.equal(current.blocks.filter((block) => block.kind === 'image').length, 1);
  assert.equal(current.blocks.find((block) => block.kind === 'tool')?.text, 'tool output');
});

test('invalid tool result images leave a note and ignore non-content updates', () => {
  const current = turn();
  update(current, {
    sessionUpdate: 'tool_call',
    toolCallId: 'tool',
    title: 'Bad capture',
    status: 'in_progress',
    content: [{ type: 'diff', path: 'file.txt', oldText: 'a', newText: 'b' }],
  });
  assert.equal(
    current.blocks.some((block) => block.kind === 'image'),
    false,
  );
  update(current, {
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tool',
    status: 'completed',
    content: [
      {
        type: 'content',
        content: { type: 'image', mimeType: 'image/gif', data: 'R0lGODlhAQABAAAAACw=' },
      },
    ],
  });
  const image = current.blocks.find((block) => block.kind === 'image');
  assert.ok(image);
  assert.equal(image.image, undefined);
  assert.match(image.note ?? '', /Image omitted/);
});

test('compaction updates create one visible marker that is patched in place', () => {
  const current = turn();
  update(current, {
    sessionUpdate: 'compaction_update',
    compactionId: 'compact-1',
    status: 'in_progress',
  });
  update(current, {
    sessionUpdate: 'compaction_update',
    compactionId: 'compact-1',
    status: 'completed',
    summary: [{ type: 'text', text: 'Condensed the conversation.' }],
  });
  const blocks = current.blocks.filter((block) => block.kind === 'compaction');
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0]!.id, 'compaction:compact-1');
  assert.equal(blocks[0]!.text, 'Condensed the conversation.');
  assert.equal(blocks[0]!.status, 'completed');
  assert.equal(blocks[0]!.title, 'Context compaction');
});
