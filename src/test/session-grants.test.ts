import assert from 'node:assert/strict';
import test from 'node:test';
import { insidePath } from '../review-types.js';
import { SessionGrants } from '../session-grants.js';

test('grants stay bound to the exact session and owner', () => {
  const grants = new SessionGrants();
  assert.equal(grants.readAllowed(), false);
  grants.grantRead();
  grants.grantWrite('temp', '/tmp');
  assert.equal(grants.readAllowed(), false);
  assert.equal(grants.writeAllowed('/tmp/file', '/tmp'), false);
  grants.bind('session', 'owner');
  assert.equal(grants.readAllowed(), false);
  grants.grantRead();
  grants.grantWrite('temp', '/tmp');
  assert.equal(grants.readAllowed(), true);
  assert.equal(grants.writeAllowed('/tmp/file', '/tmp'), true);
  grants.bind('session', 'owner');
  assert.equal(grants.readAllowed(), true);
  assert.equal(grants.writeAllowed('/tmp/file', '/tmp'), true);
  grants.bind('other', 'owner');
  assert.equal(grants.readAllowed(), false);
  assert.equal(grants.writeAllowed('/tmp/file', '/tmp'), false);
  grants.grantRead();
  grants.grantWrite('all');
  grants.bind('session', 'other');
  assert.equal(grants.readAllowed(), false);
  assert.equal(grants.writeAllowed('/var/file', undefined), false);
  grants.bind('', 'owner');
  grants.grantRead();
  assert.equal(grants.readAllowed(), false);
});

test('read and write grants are independent and clear also unbinds identity', () => {
  const grants = new SessionGrants();
  grants.bind('session', 'owner');
  grants.grantRead();
  assert.equal(grants.readAllowed(), true);
  assert.equal(grants.writeAllowed('/tmp/file', '/tmp'), false);
  assert.equal(grants.writeAllowed('/var/file', undefined), false);
  grants.grantWrite('all');
  assert.equal(grants.readAllowed(), true);
  assert.equal(grants.writeAllowed('/var/file', undefined), true);
  grants.clear();
  assert.equal(grants.readAllowed(), false);
  assert.equal(grants.writeAllowed('/var/file', undefined), false);
  grants.grantRead();
  grants.grantWrite('all');
  assert.equal(grants.readAllowed(), false);
  assert.equal(grants.writeAllowed('/var/file', undefined), false);
  grants.bind('next', 'owner');
  assert.equal(grants.readAllowed(), false);
  grants.grantRead();
  assert.equal(grants.readAllowed(), true);
});

test('temp grants use canonical path boundaries and reject other roots', () => {
  assert.equal(insidePath('/tmp', '/tmp'), true);
  assert.equal(insidePath('/tmp', '/tmp/file'), true);
  assert.equal(insidePath('/tmp', '/tmp/sub/file'), true);
  assert.equal(insidePath('/tmp', '/tmp-evil/file'), false);
  assert.equal(insidePath('/tmp', '/tmp/../etc/passwd'), false);
  assert.equal(insidePath('/tmp', '/etc/passwd'), false);
  assert.equal(insidePath('/tmp', 'tmp/file'), false);
  assert.equal(insidePath('tmp', '/tmp/file'), false);
  assert.equal(insidePath('/tmp', '/tmp\0/file'), false);
  const grants = new SessionGrants();
  grants.bind('session', 'owner');
  grants.grantWrite('temp', '/tmp');
  assert.equal(grants.writeAllowed('/tmp/file', '/tmp'), true);
  assert.equal(grants.writeAllowed('/tmp', '/tmp/'), true);
  assert.equal(grants.writeAllowed('/tmp/sub/file', undefined), true);
  assert.equal(grants.writeAllowed('/tmp-evil/file', '/tmp'), false);
  assert.equal(grants.writeAllowed('/tmp/../etc/passwd', '/tmp'), false);
  assert.equal(grants.writeAllowed('/var/tmp/file', '/var/tmp'), false);
  assert.equal(grants.writeAllowed('/tmp/file', '/var/tmp'), false);
  const unscoped = new SessionGrants();
  unscoped.bind('session', 'owner');
  unscoped.grantWrite('temp');
  assert.equal(unscoped.writeAllowed('/tmp/file', undefined), false);
  assert.equal(unscoped.writeAllowed('/tmp/file', '/tmp'), true);
});

test('generic write grants cover outside paths and upgrade temp grants', () => {
  const grants = new SessionGrants();
  grants.bind('session', 'owner');
  grants.grantWrite('temp', '/tmp');
  assert.equal(grants.writeAllowed('/var/file', undefined), false);
  grants.grantWrite('all');
  assert.equal(grants.writeAllowed('/var/file', undefined), true);
  assert.equal(grants.writeAllowed('/etc/passwd', '/tmp'), true);
  assert.equal(grants.writeAllowed('var/file', undefined), false);
  grants.grantWrite('temp', '/tmp');
  assert.equal(grants.writeAllowed('/var/file', undefined), true);
  assert.deepEqual(grants.presentation(), {
    readSession: false,
    tempWriteSession: false,
    writeSession: true,
    commandsSession: false,
    browserSession: false,
    tempRoot: null,
  });
});

test('presentation exposes active grants only while bound', () => {
  const grants = new SessionGrants();
  assert.deepEqual(grants.presentation(), {
    readSession: false,
    tempWriteSession: false,
    writeSession: false,
    commandsSession: false,
    browserSession: false,
    tempRoot: null,
  });
  grants.bind('session', 'owner');
  grants.grantRead();
  grants.grantWrite('temp', '/tmp');
  assert.deepEqual(grants.presentation(), {
    readSession: true,
    tempWriteSession: true,
    writeSession: false,
    commandsSession: false,
    browserSession: false,
    tempRoot: '/tmp',
  });
  grants.clear();
  assert.deepEqual(grants.presentation(), {
    readSession: false,
    tempWriteSession: false,
    writeSession: false,
    commandsSession: false,
    browserSession: false,
    tempRoot: null,
  });
});

test('command grants are session-bound, independent and cleared with identity', () => {
  const grants = new SessionGrants();
  grants.grantCommands();
  assert.equal(grants.commandsAllowed(), false);
  grants.bind('session', 'owner');
  assert.equal(grants.commandsAllowed(), false);
  grants.grantCommands();
  assert.equal(grants.commandsAllowed(), true);
  assert.equal(grants.readAllowed(), false);
  assert.equal(grants.writeAllowed('/tmp/file', '/tmp'), false);
  grants.bind('session', 'owner');
  assert.equal(grants.commandsAllowed(), true);
  grants.bind('other', 'owner');
  assert.equal(grants.commandsAllowed(), false);
  grants.grantCommands();
  grants.clear();
  assert.equal(grants.commandsAllowed(), false);
  assert.equal(grants.presentation().commandsSession, false);
  grants.bind('session', 'owner');
  grants.grantCommands();
  assert.equal(grants.presentation().commandsSession, true);
});

test('browser grants are session-bound, independent and revocable', () => {
  const grants = new SessionGrants();
  grants.grantBrowser();
  assert.equal(grants.browserAllowed(), false);
  grants.bind('session', 'owner');
  assert.equal(grants.browserAllowed(), false);
  grants.grantRead();
  grants.grantBrowser();
  assert.equal(grants.browserAllowed(), true);
  assert.equal(grants.readAllowed(), true);
  assert.equal(grants.commandsAllowed(), false);
  assert.equal(grants.writeAllowed('/tmp/file', '/tmp'), false);
  assert.equal(grants.presentation().browserSession, true);
  grants.revokeBrowser();
  assert.equal(grants.browserAllowed(), false);
  assert.equal(grants.readAllowed(), true);
  assert.equal(grants.presentation().browserSession, false);
  grants.grantBrowser();
  grants.bind('other', 'owner');
  assert.equal(grants.browserAllowed(), false);
  grants.grantBrowser();
  grants.clear();
  assert.equal(grants.browserAllowed(), false);
});
