import test from 'node:test';
import assert from 'node:assert/strict';
import { setTurnChildren } from '../session-children.js';
import type { ChildEntry } from '../child-registry.js';
import type { SavedSession, Turn } from '../state.js';

const children: ChildEntry[] = [{ id: 'child-1', status: 'running', transcript: [] }];

function turn(id: string): Turn {
  return { id, prompt: '', status: 'running', startedAt: 1, blocks: [] };
}

test('child roster updates bind to the current or saved turn and ignore missing prompts', () => {
  const current = turn('turn-current');
  current.blocks = [{ id: 'parent', kind: 'text', text: 'parent answer' }];
  const savedTurn = turn('turn-saved');
  const saved: SavedSession = { id: 'session', root: '/', label: 'session', turns: [savedTurn] };
  let published = 0;
  setTurnChildren('turn-current', children, current, undefined, () => published++);
  assert.equal(current.children, children);
  assert.deepEqual(current.blocks, [{ id: 'parent', kind: 'text', text: 'parent answer' }]);
  setTurnChildren('turn-saved', children, undefined, saved, () => published++);
  assert.equal(savedTurn.children, children);
  setTurnChildren('missing', children, current, saved, () => published++);
  assert.equal(published, 2);
  setTurnChildren('turn-current', [], turn('other'), undefined, () => published++);
  assert.equal(current.children, children);
});
