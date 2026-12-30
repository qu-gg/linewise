import assert from 'node:assert/strict';
import test from 'node:test';
import { element, messages, turn, update } from './webview-setup.js';

test('protocol notes, tool intent and locations render in the transcript', () => {
  update({
    turns: [
      turn([
        { id: 'note', kind: 'note', title: 'Note', text: 'Displayed **note**' },
        {
          id: 'tool-1',
          kind: 'tool',
          toolName: 'Grep',
          status: 'completed',
          intent: 'Find config',
          location: { path: '/workspace/src/app.ts', line: 12 },
          input: '{"pattern":"config"}',
          text: 'found',
        },
      ]),
    ],
  });
  assert.equal(element('.note-block').textContent!.trim(), 'NoteDisplayed note');
  assert.equal(element('.tool-intent').textContent, 'Find config');
  const location = element<HTMLButtonElement>('.tool-location');
  assert.match(location.textContent!, /src\/app\.ts:12/);
  location.click();
  assert.deepEqual(messages.at(-1), {
    v: 1,
    type: 'link',
    href: '#file:/workspace/src/app.ts:12',
  });
});
