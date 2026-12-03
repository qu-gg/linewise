import test from 'node:test';
import assert from 'node:assert/strict';
import { childrenPanel } from '../../media/children.js';

const ui = {
  escape: (value: unknown) =>
    String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
  expanded: {},
};

test('child roster renders bounded status and transcript without raw HTML', () => {
  assert.equal(childrenPanel({ id: 'turn-1', children: [] }, ui), '');
  const markup = childrenPanel(
    {
      id: 'turn-1',
      children: [
        {
          id: 'child-1',
          name: 'scout',
          agent: 'sub',
          status: 'running',
          transcript: [
            { kind: 'tool', text: 'read', name: 'read', status: 'completed' },
            { kind: 'text', text: '<script>alert(1)</script>' },
          ],
        },
        { id: 'child-2', status: 'completed', transcript: [] },
      ],
    },
    ui,
  );
  assert.match(markup, /Delegated children/);
  assert.match(markup, /<span class="child-count">2<\/span>/);
  assert.match(markup, /child-status status-running">Running/);
  assert.match(markup, /child-status status-completed">Completed/);
  assert.match(markup, /<span class="child-tool-name">read<\/span>/);
  assert.match(markup, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(markup, /<script>/);
  assert.match(markup, /No transcript captured\./);
  assert.match(markup, /data-disclosure="child:child-1" open/);
});
