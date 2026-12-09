import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import test from 'node:test';
import {
  browserApproval,
  commandApproval,
  fileApproval,
  memoryApproval,
  visible,
} from '../approval-prompts.js';
import { canonicalTempRoot } from '../path-guard.js';

test('command cards show shell scripts without changing exact execution details', () => {
  const command = {
    command: '/bin/bash',
    args: ['-l', '-c', 'echo first\necho second'],
    cwd: '/workspace',
    env: { EXPLICIT: 'value' },
    outputByteLimit: 100,
  };
  const card = commandApproval(command);
  assert.equal(card.title, 'Run bash command?');
  assert.equal(card.summary, 'echo first\necho second');
  assert.match(card.details, /Executable: "\/bin\/bash"/);
  assert.match(card.details, /EXPLICIT/);
  assert.match(card.details, /Keep\/Discard|Source Control/);
  for (const flag of ['-c', '-lc']) {
    assert.equal(commandApproval({ ...command, args: [flag, 'pwd'] }).summary, 'pwd');
  }
  assert.equal(commandApproval({ ...command, args: [] }).summary, '"/bin/bash"');
  assert.equal(
    commandApproval({ ...command, args: ['-x', '-c', 'pwd'] }).summary,
    '"/bin/bash" "-x" "-c" "pwd"',
  );
  assert.equal(
    commandApproval({ ...command, command: '/bin/echo', args: ['a b', ''] }).summary,
    '"/bin/echo" "a b" ""',
  );
  const control = String.fromCharCode(0x202e);
  assert.equal(
    commandApproval({ ...command, args: ['-c', `visible${control}hidden`] }).summary,
    'visible\\u202ehidden',
  );
  assert.equal(visible('\0\r\n\t'), '\\u0000\\u000d\n\t');
  assert.equal(visible('\u{e0001}'), '\\u{e0001}');
});

test('file cards distinguish reads and mutations and retain full proposed diffs', () => {
  const read = fileApproval({ kind: 'read', path: '/private/file' });
  assert.equal(read.summary, '/private/file');
  assert.match(read.notice, /sent to the configured model/);
  assert.match(read.details, /configured model provider/);
  const moved = fileApproval({
    kind: 'move',
    path: '/from',
    destination: '/to',
    before: 'old',
    after: 'new',
  });
  assert.equal(moved.destination, '/to');
  assert.match(moved.details, /--- \/from/);
  assert.match(moved.details, /\+\+\+ \/to/);
  const created = fileApproval({ kind: 'write', path: '/new', after: 'x'.repeat(7000) });
  assert.ok(created.details.length > 7000);
  const deleted = fileApproval({ kind: 'delete', path: '/old', before: 'gone' });
  assert.match(deleted.details, /-gone/);
});

test('file cards offer only grants that apply to the approved path', () => {
  const read = fileApproval({ kind: 'read', path: '/private/file' });
  assert.deepEqual(read.grants, ['read-session']);
  assert.equal(read.tempRoot, undefined);
  assert.match(read.notice, /reads only/);
  const created = fileApproval(
    { kind: 'write', path: '/tmp/scratch/new', after: 'x' },
    { tempRoot: '/tmp' },
  );
  assert.deepEqual(created.grants, ['temp-write-session', 'write-session']);
  assert.equal(created.tempRoot, '/tmp');
  assert.match(created.notice, /session only/);
  assert.match(created.notice, /delete and move/);
  const outside = fileApproval(
    { kind: 'delete', path: '/var/old', before: 'gone' },
    { tempRoot: '/tmp' },
  );
  assert.deepEqual(outside.grants, ['write-session']);
  const moved = fileApproval(
    { kind: 'move', path: '/tmp/from', destination: '/tmp/to', before: 'old', after: 'new' },
    { tempRoot: '/tmp' },
  );
  assert.deepEqual(moved.grants, ['temp-write-session', 'write-session']);
  const escaping = fileApproval(
    { kind: 'move', path: '/tmp/from', destination: '/var/to', before: 'old', after: 'new' },
    { tempRoot: '/tmp' },
  );
  assert.deepEqual(escaping.grants, ['write-session']);
  for (const path of ['/tmp-evil/file', '/tmp/../etc/passwd', 'tmp/file']) {
    assert.deepEqual(
      fileApproval({ kind: 'write', path, after: 'x' }, { tempRoot: '/tmp' }).grants,
      ['write-session'],
    );
  }
  assert.deepEqual(
    fileApproval({ kind: 'read', path: '/tmp/file' }, { grants: ['write-session'] }).grants,
    [],
  );
  assert.deepEqual(
    fileApproval(
      { kind: 'write', path: '/var/file', after: 'x' },
      { grants: ['read-session', 'temp-write-session', 'write-session'], tempRoot: '/tmp' },
    ).grants,
    ['write-session'],
  );
});

test('file cards fall back to the canonical temp root and reject unusable roots', () => {
  assert.equal(canonicalTempRoot(), realpathSync(tmpdir()));
  assert.equal(
    canonicalTempRoot(() => {
      throw new Error('temporary directory unavailable');
    }),
    undefined,
  );
  const fallback = fileApproval({
    kind: 'write',
    path: `${canonicalTempRoot()}/linewise-fallback`,
    after: 'x',
  });
  assert.deepEqual(fallback.grants, ['temp-write-session', 'write-session']);
  const relative = fileApproval(
    { kind: 'write', path: '/tmp/file', after: 'x' },
    { tempRoot: 'tmp' },
  );
  assert.deepEqual(relative.grants, ['write-session']);
  assert.equal(relative.tempRoot, undefined);
  const missingDestination = fileApproval(
    { kind: 'move', path: '/tmp/from', before: 'a', after: 'b' },
    { tempRoot: '/tmp' },
  );
  assert.deepEqual(missingDestination.grants, ['write-session']);
});

test('once-only file notices remain explicit when no session grant is offered', () => {
  assert.match(
    fileApproval({ kind: 'read', path: '/private/file' }, { grants: [] }).notice,
    /Allow applies once/,
  );
  assert.match(
    fileApproval({ kind: 'write', path: '/var/file', after: 'x' }, { grants: [] }).notice,
    /Allow applies once/,
  );
});

test('browser cards offer only the browser session grant and state the sandbox limits', () => {
  const card = browserApproval({
    action: 'click',
    pageId: '00000000-0000-4000-8000-000000000000',
    selector: '#save',
  });
  assert.equal(card.kind, 'command');
  assert.deepEqual(card.grants, ['browser-session']);
  assert.equal(card.configurable, false);
  assert.match(card.notice, /Allow Once approves this action only/);
  assert.match(card.notice, /does not approve commands, fetch, reads or file changes/);
  assert.match(card.notice, /not an OS or network sandbox/);
  assert.match(card.notice, /submit forms/);
  assert.match(card.notice, /Close Owned Browser/);
});

test('memory cards name the operation, backend, scope and bounded content', () => {
  const memory = {
    requested: 'mnemopi',
    effective: 'mnemopi',
    source: 'workspace',
    available: true,
    scope: 'per-project',
    autoRetain: false,
    tools: { retain: true, recall: true, memoryEdit: true, reflect: false, learn: false },
  } as const;
  const retain = memoryApproval(
    { tool: 'retain', items: [{ content: 'save this\u0007 secret', context: 'context' }] },
    memory,
  );
  assert.equal(retain.kind, 'memory');
  assert.equal(retain.configurable, false);
  assert.match(retain.summary, /retain · 1 item/);
  assert.match(retain.details, /Backend: mnemopi/);
  assert.match(retain.details, /Scope: per-project/);
  assert.match(retain.details, /save this\\u0007 secret/);
  assert.match(retain.details, /Context: context/);
  assert.match(retain.notice, /persists across conversations/);
  assert.match(retain.notice, /not undone by Stop/);

  const edit = memoryApproval(
    {
      tool: 'memory_edit',
      op: 'update',
      id: 'abc123',
      content: 'replacement',
      importance: 0.5,
    },
    memory,
  );
  assert.match(edit.summary, /memory_edit update · abc123/);
  assert.match(edit.details, /Importance: 0.5/);
  assert.match(edit.details, /Replacement content:\nreplacement/);

  const batch = memoryApproval(
    {
      tool: 'retain',
      items: Array.from({ length: 6 }, (_, index) => ({ content: `item ${index}` })),
    },
    memory,
  );
  assert.match(batch.details, /2 more item\(s\)/);
});
