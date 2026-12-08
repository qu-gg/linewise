import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setup, pendingApproval as pending } from './extension-setup.js';
import { transport } from './acp-fixture.js';
import { seedFile } from './vscode-fixture.js';

interface PromptHost {
  request(message: object): Promise<unknown>;
}

function promptResult(host: PromptHost, text: string) {
  return host.request({ type: 'prompt', text }).then(
    () => undefined,
    (error: unknown) => error,
  );
}

function writeOutside(target: string, content: string) {
  transport.onPrompt = async () => {
    await transport.client!.handlers.write!({
      sessionId: transport.client!.sessionId,
      path: target,
      content,
    });
  };
}

test('temp write session grants cover later outside writes', async (context) => {
  const host = await setup(context);
  await host.request({ type: 'connect' });
  const outside = path.dirname(host.root);
  const first = path.join(outside, 'grant-first.txt');
  seedFile(first, 'before\n');
  writeOutside(first, 'one\n');
  const firstRun = promptResult(host, 'Write first');
  const card = await pending(host);
  assert.equal(card.kind, 'file');
  assert.ok(card.grants?.includes('temp-write-session'));
  assert.ok(card.grants?.includes('write-session'));
  await host.request({
    type: 'approval',
    id: randomUUID(),
    decision: 'allow',
    grant: 'write-session',
  });
  assert.equal(host.status()!.approval!.id, card.id);
  await host.request({
    type: 'approval',
    id: card.id,
    decision: 'allow',
    grant: 'temp-write-session',
  });
  assert.equal(await firstRun, undefined);
  assert.equal(host.status()!.changes.length, 1);
  const second = path.join(outside, 'grant-second.txt');
  seedFile(second, 'before\n');
  writeOutside(second, 'two\n');
  assert.equal(await promptResult(host, 'Write second'), undefined);
  assert.equal(host.status()!.approval, undefined);
  assert.equal(host.status()!.changes.length, 2);
});

test('read session grants are independently scoped and forged grants are rejected', async (context) => {
  const host = await setup(context);
  await host.request({ type: 'connect' });
  const outside = path.dirname(host.root);
  const readTarget = path.join(outside, 'grant-read.txt');
  seedFile(readTarget, 'read me');
  transport.onPrompt = async () => {
    await transport.client!.handlers.read!({
      sessionId: transport.client!.sessionId,
      path: readTarget,
      line: 1,
      limit: 10,
    });
  };
  const forged = promptResult(host, 'Read with a forged write grant');
  const readCard = await pending(host);
  assert.deepEqual(readCard.grants, ['read-session']);
  await host.request({
    type: 'approval',
    id: readCard.id,
    decision: 'allow',
    grant: 'write-session',
  });
  assert.match(String(await forged), /not approved/);
  assert.equal(host.status()!.changes.length, 0);
  const granted = promptResult(host, 'Read with a session grant');
  const grantCard = await pending(host);
  await host.request({
    type: 'approval',
    id: grantCard.id,
    decision: 'allow',
    grant: 'read-session',
  });
  assert.equal(await granted, undefined);
  assert.equal(await promptResult(host, 'Read again'), undefined);
  assert.equal(host.status()!.approval, undefined);
});

test('Stop clears session grants and late approvals cannot re-arm them', async (context) => {
  const host = await setup(context);
  await host.request({ type: 'connect' });
  const outside = path.dirname(host.root);
  const first = path.join(outside, 'grant-first.txt');
  seedFile(first, 'before\n');
  writeOutside(first, 'one\n');
  const firstRun = promptResult(host, 'Write first');
  const card = await pending(host);
  await host.request({
    type: 'approval',
    id: card.id,
    decision: 'allow',
    grant: 'write-session',
  });
  assert.equal(await firstRun, undefined);
  assert.equal(host.status()!.grants.writeSession, true);
  await host.request({ type: 'cancel' });
  assert.equal(host.status()!.grants.writeSession, false);
  const third = path.join(outside, 'grant-third.txt');
  seedFile(third, 'before\n');
  writeOutside(third, 'three\n');
  const stale = promptResult(host, 'Write after Stop');
  const cleared = await pending(host);
  await host.request({
    type: 'approval',
    id: card.id,
    decision: 'allow',
    grant: 'write-session',
  });
  assert.equal(host.status()!.approval!.id, cleared.id);
  assert.equal(host.status()!.grants.writeSession, false);
  await host.request({ type: 'approval', id: cleared.id, decision: 'skip' });
  assert.match(String(await stale), /not approved/);
});

test('history rollback clears armed session grants before any boundary work', async (context) => {
  const host = await setup(context);
  await host.request({ type: 'connect' });
  const outside = path.dirname(host.root);
  const target = path.join(outside, 'grant-history.txt');
  seedFile(target, 'before\n');
  writeOutside(target, 'after\n');
  const run = promptResult(host, 'Write outside');
  const card = await pending(host);
  await host.request({
    type: 'approval',
    id: card.id,
    decision: 'allow',
    grant: 'write-session',
  });
  assert.equal(await run, undefined);
  assert.equal(host.status()!.grants.writeSession, true);
  const turn = host.status()!.turns[0]!;
  await assert.rejects(
    host.request({ type: 'forkTurn', id: turn.id, boundary: 'before' }),
    /verified native history boundary/,
  );
  assert.deepEqual(host.status()!.grants, {
    readSession: false,
    tempWriteSession: false,
    writeSession: false,
    commandsSession: false,
    browserSession: false,
    tempRoot: null,
  });
  assert.equal(host.status()!.approvalCount, 0);
});

test('opening the session manager keeps a pending outside write approval answerable', async (context) => {
  const host = await setup(context);
  await host.request({ type: 'connect' });
  const target = path.join(path.dirname(host.root), 'late-sessions.txt');
  seedFile(target, 'before\n');
  writeOutside(target, 'after\n');
  const first = promptResult(host, 'Write outside');
  const card = await pending(host);
  assert.equal(card.kind, 'file');
  await host.request({ type: 'sessions' });
  assert.equal(host.status()!.approvalCount, 1);
  assert.deepEqual(host.status()!.grants, {
    readSession: false,
    tempWriteSession: false,
    writeSession: false,
    commandsSession: false,
    browserSession: false,
    tempRoot: null,
  });
  await host.request({
    type: 'approval',
    id: card.id,
    decision: 'allow',
    grant: 'write-session',
  });
  assert.equal(await first, undefined);
  assert.equal(host.status()!.approvalCount, 0);
  assert.equal(host.status()!.changes.length, 1);
});

test('cancelled outside write approvals cannot re-arm grants after cancel', async (context) => {
  const host = await setup(context);
  await host.request({ type: 'connect' });
  const target = path.join(path.dirname(host.root), 'late-cancel.txt');
  seedFile(target, 'before\n');
  writeOutside(target, 'after\n');
  const first = promptResult(host, 'Write outside');
  const card = await pending(host);
  assert.equal(card.kind, 'file');
  await host.request({ type: 'cancel' });
  assert.equal(host.status()!.approvalCount, 0);
  assert.deepEqual(host.status()!.grants, {
    readSession: false,
    tempWriteSession: false,
    writeSession: false,
    commandsSession: false,
    browserSession: false,
    tempRoot: null,
  });
  await host.request({
    type: 'approval',
    id: card.id,
    decision: 'allow',
    grant: 'write-session',
  });
  assert.equal(await first, undefined);
  assert.equal(host.status()!.changes.length, 0);
  const next = promptResult(host, 'Write outside');
  const second = await pending(host);
  assert.notEqual(second.id, card.id);
  await host.request({ type: 'approval', id: second.id, decision: 'allow' });
  assert.equal(await next, undefined);
  assert.equal(host.status()!.changes.length, 1);
});

test('New Session runs parallel without adopting a pending approval or grants', async (context) => {
  const host = await setup(context);
  await host.request({ type: 'connect' });
  const target = path.join(path.dirname(host.root), 'parallel-approval.txt');
  seedFile(target, 'before\n');
  writeOutside(target, 'after\n');
  const previousId = host.status()!.sessionId!;
  const first = promptResult(host, 'Write outside');
  const card = await pending(host);
  transport.nextSessionId = 'parallel-new';
  await host.request({ type: 'new' });
  assert.equal(host.status()!.sessionId, 'parallel-new');
  assert.equal(host.status()!.approvalCount, 0);
  assert.deepEqual(host.status()!.grants, {
    readSession: false,
    tempWriteSession: false,
    writeSession: false,
    commandsSession: false,
    browserSession: false,
    tempRoot: null,
  });
  const previous = () => host.status()!.sessions.find((session) => session.id === previousId)!;
  assert.equal(previous().approvalCount, 1);
  await host.request({
    type: 'approval',
    id: card.id,
    decision: 'allow',
    grant: 'write-session',
  });
  assert.equal(host.status()!.approvalCount, 0);
  assert.equal(previous().approvalCount, 1);
  await host.request({ type: 'resumeSession', id: previousId });
  assert.equal(host.status()!.approval!.id, card.id);
  await host.request({
    type: 'approval',
    id: card.id,
    decision: 'allow',
    grant: 'write-session',
  });
  assert.equal(await first, undefined);
  assert.equal(host.status()!.grants.writeSession, true);
  assert.equal(host.status()!.changes.length, 1);
});

test('file approval cards display the journal temp root that enforcement uses', async (context) => {
  const host = await setup(context);
  const frozen = realpathSync(os.tmpdir());
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = host.storage;
  context.after(() => {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
  });
  await host.request({ type: 'connect' });
  const target = path.join(path.dirname(host.root), 'temp-scope.txt');
  seedFile(target, 'before\n');
  writeOutside(target, 'after\n');
  const run = promptResult(host, 'Write to temp');
  const card = await pending(host);
  assert.equal(card.tempRoot, frozen);
  assert.ok(card.grants?.includes('temp-write-session'));
  await host.request({
    type: 'approval',
    id: card.id,
    decision: 'allow',
    grant: 'temp-write-session',
  });
  assert.equal(await run, undefined);
  assert.equal(host.status()!.grants.tempWriteSession, true);
  assert.equal(host.status()!.grants.tempRoot, frozen);
});
