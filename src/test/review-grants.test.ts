import assert from 'node:assert/strict';
import { realpath, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PathGuard, ReviewJournal } from '../review.js';
import {
  applyRecoveredHunk,
  decideMoveGrant,
  decideReadGrant,
  decideWriteGrant,
  knownMoveImage,
} from '../review-types.js';
import type { ApprovalDecision, Change, FileOperation } from '../review-types.js';
import { SessionGrants } from '../session-grants.js';
import { fixture } from './review-fixture.js';

function decider(initial: ApprovalDecision) {
  const decisions: ApprovalDecision[] = [initial];
  let calls = 0;
  return {
    decide: async () => {
      calls++;
      const decision = decisions.shift();
      if (decision === undefined) throw new Error('Unexpected approval request.');
      return decision;
    },
    calls: () => calls,
  };
}

function decideMove(
  grants: SessionGrants | undefined,
  decision: ApprovalDecision,
  source: string,
  destination: string,
  tempRoot: string | undefined,
) {
  return decideMoveGrant(grants, decider(decision).decide, source, destination, 'a', 'b', tempRoot);
}

test('read decisions honor active grants and record read-session only while bound', async () => {
  assert.equal(await decideReadGrant(undefined, async () => 'allow', '/outside/file'), true);
  assert.equal(await decideReadGrant(undefined, async () => 'skip', '/outside/file'), false);
  const grants = new SessionGrants();
  grants.bind('session', 'owner');
  const source = decider('read-session');
  assert.equal(await decideReadGrant(grants, source.decide, '/outside/file'), true);
  assert.equal(grants.readAllowed(), true);
  assert.equal(await decideReadGrant(grants, source.decide, '/outside/other'), true);
  assert.equal(source.calls(), 1);
});

test('write decisions apply temp and generic grants only to eligible paths', async () => {
  const operation: FileOperation = { kind: 'write', path: '/tmp/file', before: null, after: 'x' };
  const temp = new SessionGrants();
  temp.bind('session', 'owner');
  assert.equal(
    await decideWriteGrant(
      temp,
      decider('temp-write-session').decide,
      operation,
      '/tmp/file',
      '/tmp',
    ),
    true,
  );
  assert.deepEqual(temp.presentation(), {
    readSession: false,
    tempWriteSession: true,
    writeSession: false,
    commandsSession: false,
    browserSession: false,
    tempRoot: '/tmp',
  });

  const unknownRoot = new SessionGrants();
  unknownRoot.bind('session', 'owner');
  assert.equal(
    await decideWriteGrant(
      unknownRoot,
      decider('temp-write-session').decide,
      operation,
      '/tmp/file',
      undefined,
    ),
    false,
  );
  assert.equal(unknownRoot.presentation().tempWriteSession, false);

  const outside = new SessionGrants();
  outside.bind('session', 'owner');
  assert.equal(
    await decideWriteGrant(
      outside,
      decider('temp-write-session').decide,
      { ...operation, path: '/var/file' },
      '/var/file',
      '/tmp',
    ),
    false,
  );

  const generic = new SessionGrants();
  generic.bind('session', 'owner');
  assert.equal(
    await decideWriteGrant(
      generic,
      decider('write-session').decide,
      { ...operation, path: '/var/file' },
      '/var/file',
      '/tmp',
    ),
    true,
  );
  assert.equal(generic.presentation().writeSession, true);

  assert.equal(
    await decideWriteGrant(undefined, async () => 'allow', operation, '/tmp/file', '/tmp'),
    true,
  );
  assert.equal(
    await decideWriteGrant(undefined, async () => 'skip', operation, '/tmp/file', '/tmp'),
    false,
  );

  const reused = decider('skip');
  assert.equal(
    await decideWriteGrant(generic, reused.decide, operation, '/var/file', '/tmp'),
    true,
  );
  assert.equal(reused.calls(), 0);
});

test('move decisions require both paths inside one temp root', async () => {
  const both = new SessionGrants();
  both.bind('session', 'owner');
  assert.equal(await decideMove(both, 'temp-write-session', '/tmp/from', '/tmp/to', '/tmp'), true);
  assert.equal(both.presentation().tempWriteSession, true);

  const asymmetric = new SessionGrants();
  asymmetric.bind('session', 'owner');
  assert.equal(
    await decideMove(asymmetric, 'temp-write-session', '/tmp/from', '/var/to', '/tmp'),
    false,
  );

  const unknownRoot = new SessionGrants();
  unknownRoot.bind('session', 'owner');
  assert.equal(
    await decideMove(unknownRoot, 'temp-write-session', '/tmp/from', '/tmp/to', undefined),
    false,
  );

  assert.equal(await decideMove(undefined, 'allow', '/tmp/from', '/tmp/to', undefined), true);
  assert.equal(await decideMove(undefined, 'skip', '/tmp/from', '/tmp/to', undefined), false);

  const generic = new SessionGrants();
  generic.bind('session', 'owner');
  assert.equal(await decideMove(generic, 'write-session', '/a/from', '/b/to', undefined), true);
  assert.equal(generic.presentation().writeSession, true);

  const reused = decider('skip');
  assert.equal(
    await decideMoveGrant(both, reused.decide, '/tmp/from', '/tmp/to', 'a', 'b', '/tmp'),
    true,
  );
  assert.equal(reused.calls(), 0);
});

test('recovered hunk intent resolves applied, pending and conflicting states', () => {
  const hunkIds = [{ id: 'hunk', signature: 'sig' }];
  const intent = { before: 'a', after: 'b', hunkIds };
  const applied: Change = {
    id: 'hunk-change',
    sessionId: 'owner',
    path: '/file',
    before: 'a',
    after: 'b',
    state: 'applying',
    updatedAt: 1,
    hunkIntent: intent,
  };
  assert.equal(applyRecoveredHunk(applied, 'b'), 'pending');
  assert.equal(applied.hunkIntent, undefined);
  assert.equal(applied.after, 'b');

  const pending: Change = { ...applied, hunkIntent: { ...intent, after: 'c' } };
  assert.equal(applyRecoveredHunk(pending, 'b'), 'pending');
  assert.equal(pending.hunkIntent, undefined);

  const conflict: Change = { ...applied, hunkIntent: { ...intent, after: 'c' } };
  assert.equal(applyRecoveredHunk(conflict, 'd'), 'conflict');
  assert.notEqual(conflict.hunkIntent, undefined);

  const noop: Change = {
    ...applied,
    before: 'b',
    after: 'b',
    hunkIntent: { ...intent, before: 'b', after: 'b' },
  };
  assert.equal(applyRecoveredHunk(noop, 'b'), null);
});

test('move image recovery accepts known intermediate and resolving states', () => {
  const destination = { path: '/to', before: null, after: 'moved' };
  const change: Change = {
    id: 'move',
    sessionId: 'owner',
    path: '/from',
    before: 'source',
    after: null,
    destination,
    intermediate: 'source',
    state: 'pending',
    updatedAt: 1,
  };
  const image = { path: '/from', before: 'source', after: null };
  assert.equal(knownMoveImage(change, image, null), true);
  assert.equal(knownMoveImage(change, image, 'unexpected'), false);
  assert.equal(knownMoveImage({ ...change, incomplete: true }, image, 'source'), true);
  assert.equal(knownMoveImage({ ...change, incomplete: true }, image, change.intermediate!), true);
  assert.equal(knownMoveImage({ ...change, resolving: true }, image, destination.after), true);
  assert.equal(knownMoveImage({ ...change, resolving: true }, image, 'other'), false);
});

test('session read grants bypass only reads until cleared and keep read/write scopes independent', async (context) => {
  const current = await fixture();
  context.after(current.cleanup);
  const grants = new SessionGrants();
  grants.bind('session', 'owner');
  const operations: FileOperation[] = [];
  const journal = new ReviewJournal(
    current.files,
    new PathGuard([current.root]),
    async () => false,
    async () => {},
    [],
    {
      grants,
      tempRoot: await realpath(current.directory),
      decide: async (operation) => {
        operations.push(operation);
        return operation.kind === 'read' ? 'read-session' : 'skip';
      },
    },
  );
  const target = path.join(current.directory, 'outside-read.txt');
  current.data.set(target, 'outside');
  assert.equal(await journal.read(target), 'outside');
  assert.equal(await journal.read(target), 'outside');
  assert.deepEqual(
    operations.map((operation) => operation.kind),
    ['read'],
  );
  await assert.rejects(journal.write('session', target, 'changed'), /not approved/);
  assert.deepEqual(
    operations.map((operation) => operation.kind),
    ['read', 'write'],
  );
  grants.clear();
  assert.equal(await journal.read(target), 'outside');
  assert.deepEqual(
    operations.map((operation) => operation.kind),
    ['read', 'write', 'read'],
  );
  // Clearing unbinds the session, so the late read-session answer cannot re-arm.
  assert.equal(grants.presentation().readSession, false);
  assert.equal(await journal.read(target), 'outside');
  assert.deepEqual(
    operations.map((operation) => operation.kind),
    ['read', 'write', 'read', 'read'],
  );
});

test('temp write grants cover create, edit and delete but not paths outside the granted root', async (context) => {
  const current = await fixture();
  context.after(current.cleanup);
  const tempRoot = await realpath(current.directory);
  const grants = new SessionGrants();
  grants.bind('session', 'owner');
  let decision: ApprovalDecision = 'temp-write-session';
  const operations: FileOperation[] = [];
  const journal = new ReviewJournal(
    current.files,
    new PathGuard([current.root]),
    async () => false,
    async () => {},
    [],
    {
      grants,
      tempRoot,
      decide: async (operation) => {
        operations.push(operation);
        return decision;
      },
    },
  );
  const target = path.join(tempRoot, 'temp.txt');
  await journal.write('session', target, 'one');
  await journal.write('session', target, 'two');
  await journal.delete('session', target);
  await journal.write('session', path.join(tempRoot, 'other.txt'), 'three');
  assert.equal(operations.length, 1);
  assert.equal(operations[0]!.kind, 'write');
  assert.equal(current.data.has(target), false);
  assert.equal(current.data.get(path.join(tempRoot, 'other.txt')), 'three');
  assert.deepEqual(grants.presentation(), {
    readSession: false,
    tempWriteSession: true,
    writeSession: false,
    commandsSession: false,
    browserSession: false,
    tempRoot,
  });
  const generic = path.join(os.tmpdir(), `omp-review-generic-${process.pid}.txt`);
  await assert.rejects(journal.write('session', generic, 'outside temp'), /not approved/);
  decision = 'write-session';
  await journal.write('session', generic, 'outside temp');
  await journal.write('session', `${generic}.next`, 'generic grant');
  assert.equal(current.data.get(generic), 'outside temp');
  assert.equal(grants.presentation().writeSession, true);
});

test('grants never bypass canonical path, symlink or traversal checks', async (context) => {
  const current = await fixture();
  context.after(current.cleanup);
  const grants = new SessionGrants();
  grants.bind('session', 'owner');
  grants.grantRead();
  grants.grantWrite('all');
  const journal = new ReviewJournal(
    current.files,
    new PathGuard([current.root]),
    async () => false,
    async () => {},
    [],
    { grants, tempRoot: await realpath(current.directory) },
  );
  await assert.rejects(journal.read(`${current.root}/../private.txt`), /traversal/);
  await assert.rejects(journal.write('session', 'relative.txt', 'x'), /absolute/);
  const link = path.join(current.root, 'dangling.txt');
  await symlink(path.join(current.directory, 'missing.txt'), link);
  await assert.rejects(journal.read(link), /dangling symbolic link/);
});

test('per-session grants and approvals never cross owners', async (context) => {
  const current = await fixture();
  context.after(current.cleanup);
  const grantsA = new SessionGrants();
  grantsA.bind('acp-a', 'owner-a');
  grantsA.grantRead();
  grantsA.grantWrite('all');
  const grantsB = new SessionGrants();
  grantsB.bind('acp-b', 'owner-b');
  const decisions: Array<[string, FileOperation['kind']]> = [];
  const journal = new ReviewJournal(
    current.files,
    new PathGuard([current.root]),
    async () => false,
    async () => {},
    [],
    {
      grantsFor: (owner) => (owner === 'owner-a' ? grantsA : grantsB),
      decideFor: async (owner, operation) => {
        decisions.push([owner, operation.kind]);
        return 'skip';
      },
      tempRoot: await realpath(current.directory),
    },
  );
  const target = path.join(current.directory, 'outside-owned.txt');
  current.data.set(target, 'outside');

  assert.equal(await journal.read(target, undefined, undefined, 'owner-a'), 'outside');
  await assert.rejects(journal.read(target, undefined, undefined, 'owner-b'), /not approved/);
  assert.deepEqual(decisions, [['owner-b', 'read']]);

  await journal.write('owner-a', target, 'a');
  await assert.rejects(journal.write('owner-b', target, 'b'), /not approved/);
  assert.deepEqual(decisions, [
    ['owner-b', 'read'],
    ['owner-b', 'write'],
  ]);
  assert.equal(grantsA.presentation().writeSession, true);
  assert.equal(grantsB.presentation().writeSession, false);
});
