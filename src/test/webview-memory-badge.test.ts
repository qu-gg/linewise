import test from 'node:test';
import assert from 'node:assert/strict';
import { dom, update, element, turn } from './webview-setup.js';

test('completed memory writes render a bounded badge under the answer', () => {
  update({
    turns: [
      turn([
        {
          id: 'retain',
          kind: 'tool',
          toolName: 'retain',
          status: 'completed',
          input: '{"items":[{"content":"first"},{"content":"second"}]}',
          text: '',
        },
        {
          id: 'edit',
          kind: 'tool',
          toolName: 'memory_edit',
          status: 'completed',
          input: '{"op":"update","id":"mem-1","content":"secret memory text"}',
          text: '',
        },
        {
          id: 'denied',
          kind: 'tool',
          toolName: 'memory_edit',
          status: 'denied',
          input: '{"op":"forget","id":"mem-2"}',
          text: '',
        },
        { id: 'answer', kind: 'text', text: 'Final answer' },
      ]),
    ],
  });
  const card = element('.memory-card');
  assert.equal(card.getAttribute('role'), 'status');
  assert.match(card.textContent!, /2 memories retained/);
  assert.match(card.textContent!, /1 memory updated/);
  assert.doesNotMatch(card.textContent!, /secret memory text|mem-1|mem-2/);
  assert.ok(
    element('.assistant-answer').compareDocumentPosition(card) &
      dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
  );
  assert.equal(element('.tool[data-disclosure="edit"]').dataset.toolIcon, 'database');

  update({
    turns: [
      turn([
        {
          id: 'denied',
          kind: 'tool',
          toolName: 'memory_edit',
          status: 'denied',
          input: '{"op":"forget","id":"mem-2"}',
          text: '',
        },
        { id: 'answer', kind: 'text', text: 'Final answer' },
      ]),
    ],
  });
  assert.equal(dom.window.document.querySelector('.memory-card'), null);
});
