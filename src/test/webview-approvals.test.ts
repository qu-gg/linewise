import assert from 'node:assert/strict';
import test from 'node:test';
import { dom, element, messages, remembered, update, input } from './webview-setup.js';

const command = {
  id: 'command-request',
  kind: 'command',
  title: 'Run bash command?',
  summary: 'printf "<script>"',
  details: 'Executable: /bin/bash\nArguments: ["-c", "printf"]',
  notice: 'Not sandboxed. Allow applies once.',
  cwd: '/workspace',
  configurable: true,
};
function choose(action: string) {
  element<HTMLButtonElement>(`[data-approval="${action}"]`).click();
}
const outside = {
  ...command,
  id: 'file-grant',
  kind: 'file',
  destination: '/outside/new.txt',
  configurable: false,
  cwd: undefined,
  grants: ['read-session', 'temp-write-session', 'write-session'],
  tempRoot: '/tmp/linewise-temp',
};

test('command approval scrolls with the conversation outside collapsed activity and escapes payloads', () => {
  update({ busy: true, cancellable: true, approval: command, approvalCount: 2 });
  const card = element('.approval-card');
  const ids = [...card.querySelectorAll('[id]')].map((element) => element.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(card.closest('.dock-sections, .activity'), null);
  assert.equal(card.parentElement, element('.transcript'));
  assert.equal(element('.chat-dock').contains(card), false);
  assert.equal(dom.window.document.querySelectorAll('.approval-card').length, 1);
  assert.equal(element('.approval-body').contains(element('.approval-meta')), false);
  assert.equal(element('.approval-body').contains(element('.approval-notice')), false);
  assert.equal(card.querySelector('script'), null);
  assert.match(card.textContent!, /<script>/);
  assert.match(card.textContent!, /1\/2/);
  assert.equal(element<HTMLButtonElement>('[data-approval="allow"]').disabled, false);
  assert.match(element('[role="status"]').textContent!, /Approval required: Run bash command/);
  assert.equal(JSON.stringify(remembered).includes('Executable:'), false);
  choose('details');
  assert.equal(element<HTMLDetailsElement>('.approval-details').open, true);
  element('[data-approval="details"]').focus();
  const status = element('[role="status"]');
  update({ error: 'unrelated update' });
  assert.equal(element<HTMLDetailsElement>('.approval-details').open, true);
  assert.equal(dom.window.document.activeElement!.id, 'approval-details-command-request');
  assert.equal(element('[role="status"]'), status);
});

test('Allow and Skip post only one-time ID decisions and cannot double-send', () => {
  update({ busy: true, approval: command });
  choose('allow');
  choose('skip');
  assert.deepEqual(messages, [{ v: 1, type: 'approval', id: command.id, decision: 'allow' }]);
  update({ approval: { ...command, id: 'next' } });
  choose('close');
  assert.deepEqual(messages.at(-1), { v: 1, type: 'approval', id: 'next', decision: 'skip' });
  update({ approval: { ...command, id: 'last' } });
  choose('skip');
  assert.equal(messages.at(-1)!.decision, 'skip');
});

test('options support keyboard dismissal and settings never approve', () => {
  update({ approval: command });
  element('[data-approval="menu"]').dispatchEvent(
    new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
  );
  assert.equal(element<HTMLElement>('.approval-menu').hidden, false);
  assert.equal(dom.window.document.activeElement!.getAttribute('role'), 'menuitem');
  for (const key of ['ArrowUp', 'ArrowDown', 'Home', 'End']) {
    element('[role="menuitem"]').dispatchEvent(
      new dom.window.KeyboardEvent('keydown', { key, bubbles: true }),
    );
    assert.equal(dom.window.document.activeElement!.getAttribute('role'), 'menuitem');
  }
  dom.window.document.dispatchEvent(
    new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
  );
  assert.equal(element<HTMLElement>('.approval-menu').hidden, true);
  element('[data-approval="menu"]').dispatchEvent(
    new dom.window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }),
  );
  element('[role="menuitem"]').dispatchEvent(
    new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true }),
  );
  assert.equal(element<HTMLElement>('.approval-menu').hidden, true);
  assert.equal(dom.window.document.activeElement!.id, 'approval-menu-command-request');
  choose('menu');
  choose('settings');
  assert.deepEqual(messages, [{ v: 1, type: 'approvalSettings', id: command.id }]);
  assert.equal(element<HTMLElement>('.approval-menu').hidden, true);
  choose('menu');
  element('#prompt').click();
  assert.equal(element<HTMLElement>('.approval-menu').hidden, true);
});

test('inline expansion and details preserve scroll while Escape never grants', () => {
  update({ approval: command });
  choose('details');
  choose('expand');
  assert.equal(element('.approval-card').classList.contains('expanded'), true);
  const body = element('.approval-body');
  body.scrollTop = 42;
  body.dispatchEvent(new dom.window.Event('scroll'));
  update({});
  assert.equal(element('.approval-body').scrollTop, 42);
  dom.window.document.dispatchEvent(
    new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
  );
  assert.equal(element('.approval-card').classList.contains('expanded'), false);
  dom.window.document.dispatchEvent(
    new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
  );
  assert.equal(element<HTMLDetailsElement>('.approval-details').open, false);
  assert.deepEqual(messages, []);
});

test('file variants have no empty grant menu and composer Enter does not approve', () => {
  update({
    busy: true,
    cancellable: true,
    approval: {
      ...command,
      id: 'file-request',
      kind: 'file',
      destination: '/new',
      configurable: false,
      cwd: undefined,
    },
  });
  assert.equal(dom.window.document.querySelector('.approval-menu'), null);
  assert.equal(dom.window.document.querySelector('.approval-command'), null);
  assert.equal(dom.window.document.querySelectorAll('.approval-file').length, 2);
  assert.equal(element('.approval-card').nextElementSibling!.id, 'composer');
  assert.equal(element('.approval-card').closest('.transcript'), null);
  assert.equal(dom.window.document.querySelectorAll('.approval-card').length, 1);
  input('#prompt', 'follow-up');
  element('#prompt').dispatchEvent(
    new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
  );
  assert.equal(messages.at(-1)!.type, 'queuePrompt');
  assert.equal(
    messages.some((message) => message.type === 'approval'),
    false,
  );
  update({ approval: { ...command, id: 'read-request', kind: 'file', configurable: false } });
  assert.equal(dom.window.document.querySelectorAll('.approval-file').length, 1);
  update({ approval: { ...command, id: 'empty-grants', kind: 'file', grants: [] } });
  assert.equal(dom.window.document.querySelector('.approval-menu'), null);
  update({ approval: undefined });
  assert.equal(dom.window.document.querySelector('.approval-card'), null);
});

test('file grants render the split menu and read/temp choices send exactly once', () => {
  update({ busy: true, approval: outside });
  const opener = element('[data-approval="menu"]');
  const menu = element<HTMLElement>('.approval-menu');
  assert.equal(opener.getAttribute('aria-haspopup'), 'menu');
  assert.equal(opener.getAttribute('aria-controls'), menu.id);
  assert.equal(opener.getAttribute('aria-expanded'), 'false');
  assert.equal(menu.hidden, true);
  choose('menu');
  assert.equal(menu.hidden, false);
  assert.equal(opener.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(
    [...menu.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent),
    [
      'Allow Once',
      'Allow All Reads in This Session',
      `Allow all under ${outside.tempRoot} for this session`,
      'Allow All External Writes, Deletes and Moves for This Session',
    ],
  );
  const generic = element('[data-approval="write-session"]');
  assert.equal(generic.classList.contains('approval-external-grant'), true);
  assert.equal(
    element('[data-approval="read-session"]').classList.contains('approval-external-grant'),
    false,
  );
  choose('read-session');
  assert.deepEqual(messages, [
    { v: 1, type: 'approval', id: outside.id, decision: 'allow', grant: 'read-session' },
  ]);
  assert.equal(dom.window.document.activeElement!.id, 'prompt');
  assert.equal(element<HTMLButtonElement>('[data-approval="allow"]').disabled, true);
  choose('skip');
  assert.equal(messages.length, 1);

  update({ approval: { ...outside, id: 'temp-grant' } });
  choose('menu');
  choose('temp-write-session');
  assert.deepEqual(messages.at(-1), {
    v: 1,
    type: 'approval',
    id: 'temp-grant',
    decision: 'allow',
    grant: 'temp-write-session',
  });
  assert.equal(dom.window.document.activeElement!.id, 'prompt');

  update({ approval: { ...outside, id: 'once-grant' } });
  choose('menu');
  choose('allow-once');
  assert.deepEqual(messages.at(-1), {
    v: 1,
    type: 'approval',
    id: 'once-grant',
    decision: 'allow',
  });
  assert.equal('grant' in messages.at(-1)!, false);
});

test('generic write grant needs an explicit in-card confirmation and cancel/escape never send', () => {
  update({ busy: true, approval: outside });
  choose('menu');
  choose('write-session');
  const confirmCard = element<HTMLElement>('.approval-confirm');
  assert.equal(messages.length, 0);
  assert.equal(confirmCard.hidden, false);
  assert.equal(element<HTMLElement>('.approval-decisions').hidden, true);
  assert.equal(confirmCard.getAttribute('role'), 'alertdialog');
  assert.equal(confirmCard.getAttribute('aria-labelledby'), `approval-confirm-title-${outside.id}`);
  assert.equal(
    confirmCard.getAttribute('aria-describedby'),
    `approval-confirm-detail-${outside.id}`,
  );
  assert.match(
    confirmCard.textContent!,
    /creating, editing, deleting and moving every outside path/,
  );
  assert.equal(dom.window.document.activeElement!.getAttribute('data-approval'), 'cancel-grant');

  dom.window.document.dispatchEvent(
    new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
  );
  assert.equal(messages.length, 0);
  choose('cancel-grant');
  assert.equal(messages.length, 0);
  assert.equal(confirmCard.hidden, true);
  assert.equal(element<HTMLElement>('.approval-decisions').hidden, false);
  assert.equal(dom.window.document.activeElement!.id, `approval-menu-${outside.id}`);

  choose('menu');
  choose('write-session');
  dom.window.document.dispatchEvent(
    new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
  );
  assert.equal(messages.length, 0);
  assert.equal(confirmCard.hidden, true);
  assert.equal(dom.window.document.activeElement!.id, `approval-menu-${outside.id}`);

  choose('menu');
  choose('write-session');
  choose('confirm-grant');
  assert.deepEqual(messages, [
    { v: 1, type: 'approval', id: outside.id, decision: 'allow', grant: 'write-session' },
  ]);
  assert.equal(dom.window.document.activeElement!.id, 'prompt');
  choose('confirm-grant');
  choose('write-session');
  assert.equal(messages.length, 1);
});

test('grant menu keyboard navigation never arms a grant or confirmation', () => {
  update({ approval: outside });
  const opener = element('[data-approval="menu"]');
  opener.dispatchEvent(
    new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
  );
  const menu = element<HTMLElement>('.approval-menu');
  assert.equal(menu.hidden, false);
  assert.equal(dom.window.document.activeElement!.getAttribute('data-approval'), 'allow-once');
  const forward = (key: string) =>
    dom.window.document.activeElement!.dispatchEvent(
      new dom.window.KeyboardEvent('keydown', { key, bubbles: true }),
    );
  forward('ArrowDown');
  assert.equal(dom.window.document.activeElement!.getAttribute('data-approval'), 'read-session');
  forward('ArrowDown');
  assert.equal(
    dom.window.document.activeElement!.getAttribute('data-approval'),
    'temp-write-session',
  );
  forward('End');
  assert.equal(dom.window.document.activeElement!.getAttribute('data-approval'), 'write-session');
  forward('Home');
  assert.equal(dom.window.document.activeElement!.getAttribute('data-approval'), 'allow-once');
  forward('ArrowUp');
  assert.equal(dom.window.document.activeElement!.getAttribute('data-approval'), 'write-session');
  dom.window.document.dispatchEvent(
    new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
  );
  assert.equal(menu.hidden, true);
  assert.equal(dom.window.document.activeElement!.id, `approval-menu-${outside.id}`);
  assert.equal(messages.length, 0);
});

test('command session grants need confirmation and send the grant once', () => {
  const granted = { ...command, grants: ['commands-session'] };
  update({ busy: true, approval: granted });
  choose('menu');
  assert.deepEqual(
    [...dom.window.document.querySelectorAll('.approval-menu [role="menuitem"]')].map(
      (item) => item.textContent,
    ),
    ['Allow Once', 'Allow All Commands in This Session', 'Configure Command Rules...'],
  );
  choose('commands-session');
  const confirm = element<HTMLElement>('.approval-confirm');
  assert.equal(messages.length, 0);
  assert.equal(confirm.hidden, false);
  assert.match(confirm.textContent!, /Allow all commands in this session/);
  assert.match(confirm.textContent!, /unsandboxed/);
  assert.match(confirm.textContent!, /YOLO safety denylist/);
  assert.equal(element('[data-approval="confirm-grant"]').textContent, 'Allow All Commands');
  choose('confirm-grant');
  assert.deepEqual(messages, [
    { v: 1, type: 'approval', id: granted.id, decision: 'allow', grant: 'commands-session' },
  ]);
  update({ approval: { ...granted, id: 'once-command' } });
  choose('menu');
  choose('allow-once');
  assert.deepEqual(messages.at(-1), {
    v: 1,
    type: 'approval',
    id: 'once-command',
    decision: 'allow',
  });
});

test('browser session grants need confirmation and never send on cancel or escape', () => {
  const browser = {
    ...command,
    id: 'browser-request',
    title: 'Allow Owned Browser Action?',
    summary: 'Browser: click',
    grants: ['browser-session'],
  };
  update({ busy: true, approval: browser });
  choose('menu');
  assert.deepEqual(
    [...dom.window.document.querySelectorAll('.approval-menu [role="menuitem"]')].map(
      (item) => item.textContent,
    ),
    ['Allow Once', 'Allow All Browser Actions in This Session'],
  );
  choose('browser-session');
  const confirm = element<HTMLElement>('.approval-confirm');
  assert.equal(messages.length, 0);
  assert.equal(confirm.hidden, false);
  assert.match(confirm.textContent!, /Allow all browser actions in this session/);
  assert.match(confirm.textContent!, /not an OS or network sandbox/);
  assert.match(confirm.textContent!, /purchases or transactions/);
  assert.match(confirm.textContent!, /Close Owned Browser revoke/);
  assert.equal(element('[data-approval="confirm-grant"]').textContent, 'Allow All Browser Actions');
  choose('cancel-grant');
  assert.equal(messages.length, 0);
  choose('menu');
  choose('browser-session');
  dom.window.document.dispatchEvent(
    new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
  );
  assert.equal(messages.length, 0);
  assert.equal(confirm.hidden, true);
  choose('menu');
  choose('browser-session');
  choose('confirm-grant');
  assert.deepEqual(messages, [
    {
      v: 1,
      type: 'approval',
      id: 'browser-request',
      decision: 'allow',
      grant: 'browser-session',
    },
  ]);
  choose('confirm-grant');
  choose('browser-session');
  choose('menu');
  assert.equal(messages.length, 1);
});

test('memory cards show a one-time decision without a grant menu', () => {
  const memory = {
    ...command,
    id: 'memory-request',
    kind: 'memory',
    title: 'Allow Memory Changes?',
    summary: 'retain · 1 item',
    details: 'Backend: mnemopi\n\nScope: per-project',
    notice: 'Memory persists across conversations. Allow applies once; Skip writes nothing.',
    configurable: false,
  };
  update({ busy: true, approval: memory });
  assert.ok(element('.approval-card').closest('.transcript'));
  assert.equal(dom.window.document.querySelector('.approval-menu'), null);
  assert.match(element('.approval-command').textContent!, /retain · 1 item/);
  assert.match(element('.approval-notice').textContent!, /persists across conversations/);
  choose('allow');
  assert.deepEqual(messages, [{ v: 1, type: 'approval', id: 'memory-request', decision: 'allow' }]);
  update({ approval: { ...memory, id: 'memory-skip' } });
  choose('skip');
  assert.deepEqual(messages.at(-1), {
    v: 1,
    type: 'approval',
    id: 'memory-skip',
    decision: 'skip',
  });
  choose('allow');
  assert.equal(messages.length, 2);
});
