import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { exchangeMutations } from '../mutations.js';
import { HostTools, setup } from './host-tools-setup.js';

test('host brokers read/delete/move preimages and refuses introducing executable shebangs and missing adapters', async (context) => {
  const { scope, cwd } = await setup(context);
  process.env.VS_OMP_ARTIFACTS_ROOT = path.join(cwd, 'private');
  context.after(() => delete process.env.VS_OMP_ARTIFACTS_ROOT);
  const directory = path.join(cwd, 'private', 'mutations');
  const calls: unknown[] = [];
  const journal = {
    read: async () => '',
    write: async () => {},
    inspect: async () => 'original',
    delete: async (...args: unknown[]) => {
      calls.push(args);
    },
    move: async (...args: unknown[]) => {
      calls.push(args);
    },
  };
  const tools = new HostTools(
    { normalize: async (_target, content) => content },
    journal,
    directory,
  );
  const target = path.join(cwd, 'source.txt');
  const move = {
    op: 'move' as const,
    path: target,
    before: 'original',
    content: 'moved',
    destination: path.join(cwd, 'destination.txt'),
  };
  await tools.run(scope, async () => {
    await exchangeMutations(directory, [
      { op: 'read', path: target },
      { op: 'delete', path: target, before: 'original' },
      move,
    ]);
    assert.equal(calls.length, 2);
    await assert.rejects(
      exchangeMutations(directory, [{ ...move, content: '#!/bin/sh' }]),
      /Executable-bit/,
    );
    await assert.rejects(
      exchangeMutations(directory, [{ op: 'write', path: target, before: null, content: '#!' }]),
      /Executable-bit/,
    );
    await exchangeMutations(directory, [
      { op: 'write', path: target, before: '#!/bin/sh\n', content: '#!/bin/sh\necho updated\n' },
    ]);
    await exchangeMutations(directory, [
      { op: 'write', path: target, before: null, content: 'const marker = "#!";\n' },
    ]);
    await exchangeMutations(directory, [{ ...move, content: 'moved "#!" marker' }]);
    await exchangeMutations(directory, [
      { ...move, before: '#!/bin/sh\n', content: '#!/bin/sh\n' },
    ]);
    assert.equal(calls.length, 4);
  });
  const missing = new HostTools(
    { normalize: async (_target, content) => content },
    { read: journal.read, write: journal.write },
    directory,
  );
  await missing.run(scope, async () => {
    for (const mutation of [
      { op: 'read' as const, path: target },
      { op: 'delete' as const, path: target, before: 'original' },
      move,
    ])
      await assert.rejects(exchangeMutations(directory, [mutation]), /journal is unavailable/);
  });
});

test('generic write permits preserving an existing shebang but refuses introducing one', async (context) => {
  const { scope } = await setup(context);
  const writes: string[] = [];
  let current: string | null = null;
  const tools = new HostTools(
    {
      normalize: async (_target, content) => content,
      read: async () => current,
    },
    {
      read: async () => '',
      write: async (_owner, _path, content) => {
        writes.push(content);
      },
    },
  );
  await tools.run(scope, async () => {
    await assert.rejects(
      tools.write({
        sessionId: scope.sessionId,
        path: '/script.py',
        content: '#!/usr/bin/env python3\n',
      }),
      /Executable-bit/,
    );
    current = '#!/usr/bin/env python3\nprint("old")\n';
    await tools.write({
      sessionId: scope.sessionId,
      path: '/script.py',
      content: '#!/usr/bin/env python3\nprint("new")\n',
    });
  });
  assert.deepEqual(writes, ['#!/usr/bin/env python3\nprint("new")\n']);
});
