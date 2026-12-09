let display = {};

function control(action, name, label, id, icon) {
  return `<button type="button" class="icon-button" id="approval-${action}-${id}" data-approval="${action}" aria-label="${label}" title="${label}">${icon(name)}</button>`;
}

function menuItem(action, name, label, id, icon, className = '') {
  const style = className ? ` class="${className}"` : '';
  return `<button type="button"${style} role="menuitem" id="approval-${action}-${id}" data-approval="${action}">${icon(name)}${label}</button>`;
}

function fileGrantItems(pending, id, icon, escape) {
  const offered = new Set(Array.isArray(pending.grants) ? pending.grants : []);
  const items = [];
  if (offered.has('read-session'))
    items.push(menuItem('read-session', 'eye', 'Allow All Reads in This Session', id, icon));
  if (offered.has('temp-write-session') && typeof pending.tempRoot === 'string' && pending.tempRoot)
    items.push(
      menuItem(
        'temp-write-session',
        'folder-library',
        `Allow all under ${escape(pending.tempRoot)} for this session`,
        id,
        icon,
      ),
    );
  if (offered.has('write-session'))
    items.push(
      menuItem(
        'write-session',
        'files',
        'Allow All External Writes, Deletes and Moves for This Session',
        id,
        icon,
        'approval-external-grant',
      ),
    );
  return items.length ? [menuItem('allow-once', 'check', 'Allow Once', id, icon), ...items] : [];
}

function commandGrantItems(pending, id, icon) {
  const offered = new Set(Array.isArray(pending.grants) ? pending.grants : []);
  const items = [];
  if (offered.has('commands-session'))
    items.push(
      menuItem('commands-session', 'terminal', 'Allow All Commands in This Session', id, icon),
    );
  if (offered.has('browser-session'))
    items.push(
      menuItem('browser-session', 'globe', 'Allow All Browser Actions in This Session', id, icon),
    );
  return items.length ? [menuItem('allow-once', 'check', 'Allow Once', id, icon), ...items] : [];
}

function approvalOptions(pending, id, icon, escape) {
  const browserPrompt = Array.isArray(pending.grants) && pending.grants.includes('browser-session');
  const command = [
    ...commandGrantItems(pending, id, icon),
    ...(pending.configurable && !browserPrompt
      ? [menuItem('settings', 'settings-gear', 'Configure Command Rules...', id, icon)]
      : []),
  ];
  const items =
    pending.kind === 'command'
      ? command
      : pending.kind === 'file'
        ? fileGrantItems(pending, id, icon, escape)
        : [];
  if (!items.length) return '';
  const optionsId = `approval-options-${id}`;
  return `<button type="button" class="icon-button" id="approval-menu-${id}" data-approval="menu" aria-label="Approval Options" title="Approval Options" aria-haspopup="menu" aria-controls="${optionsId}" aria-expanded="false">${icon('chevron-down')}</button><div class="approval-menu" role="menu" id="${optionsId}" aria-label="Approval Options" hidden>${items.join('')}</div>`;
}

function approvalPreview(pending, escape, icon) {
  if (pending.kind === 'memory')
    return `<pre class="approval-command"><code>${escape(pending.summary)}</code></pre>`;
  return pending.kind === 'command'
    ? `<pre class="approval-command"><code>${escape(pending.summary)}</code></pre>`
    : `<div class="approval-file">${icon('file')}<span>${escape(pending.summary)}</span></div>${pending.destination ? `<div class="approval-file">${icon('arrow-right')}<span>${escape(pending.destination)}</span></div>` : ''}`;
}

function approvalHeader(state, id, icon) {
  return `${state.approvalCount > 1 ? `<span class="approval-count">1/${state.approvalCount}</span>` : ''}${control('expand', display.expanded ? 'screen-normal' : 'screen-full', display.expanded ? 'Restore Confirmation Size' : 'Expand Confirmation Up', id, icon)}${control('close', 'close', 'Skip', id, icon)}`;
}

function grantConfirm(pending, id) {
  const granted = Array.isArray(pending.grants) ? pending.grants : [];
  const variants = [
    {
      match: pending.kind === 'command' && granted.includes('commands-session'),
      title: 'Allow all commands in this session?',
      detail:
        'Commands run unsandboxed with host permissions. Explicit deny and ask rules and the YOLO safety denylist still apply. This does not allow outside-workspace file changes, browser actions or credentials.',
      action: 'Allow All Commands',
    },
    {
      match: pending.kind === 'command' && granted.includes('browser-session'),
      title: 'Allow all browser actions in this session?',
      detail:
        'Browser actions are not an OS or network sandbox. Click, fill, press and select can submit forms, trigger purchases or transactions, send data or authenticate to a site. This grant lasts only for this session and owner. Stop, disconnect, reload, workspace-trust or session change, history rollback and Close Owned Browser revoke it. Server-side effects are not undone by Stop or rewind.',
      action: 'Allow All Browser Actions',
    },
    {
      match: pending.kind === 'file' && granted.includes('write-session'),
      title: 'Allow all file changes outside the workspace for this session?',
      detail:
        'This covers creating, editing, deleting and moving every outside path until this session ends.',
      action: 'Allow All Outside Changes',
    },
  ];
  const variant = variants.find((entry) => entry.match);
  if (!variant) return '';
  const { title, detail, action } = variant;
  return `<div class="approval-confirm" role="alertdialog" aria-labelledby="approval-confirm-title-${id}" aria-describedby="approval-confirm-detail-${id}"${display.confirm ? '' : ' hidden'}><p class="approval-confirm-title" id="approval-confirm-title-${id}">${title}</p><p class="approval-confirm-detail" id="approval-confirm-detail-${id}">${detail}</p><div class="approval-confirm-actions"><button type="button" class="approval-confirm-allow" id="approval-confirm-grant-${id}" data-approval="confirm-grant">${action}</button><button type="button" class="approval-confirm-cancel" id="approval-cancel-grant-${id}" data-approval="cancel-grant" aria-label="Cancel allowing all changes">Cancel</button></div></div>`;
}

function approvalMeta(state, pending, escape, icon) {
  const cwd = pending.cwd
    ? `<span class="approval-cwd" title="${escape(pending.cwd)}">${escape(pending.cwd)}</span>`
    : '';
  return `<div class="approval-meta">${icon('vm')}<span>${escape(state.host ?? 'Local')}</span>${cwd}</div>`;
}

function acceptsKind(pending, kind) {
  return pending.kind === kind || (kind === 'command' && pending.kind === 'memory');
}
export function approvalCard(state, { escape, icon }, kind) {
  const pending = state.approval;
  if (display.id !== pending?.id) display = { id: pending?.id };
  if (!pending || !acceptsKind(pending, kind)) return '';
  const id = escape(pending.id);
  const title = escape(pending.title);
  const decisions = `<div class="approval-decisions"${display.confirm ? ' hidden' : ''}><div class="approval-split"><button type="button" class="approval-allow" id="approval-allow-${id}" data-approval="allow">Allow Once</button>${approvalOptions(pending, id, icon, escape)}</div><button type="button" class="approval-skip" id="approval-skip-${id}" data-approval="skip">Skip</button></div>${grantConfirm(pending, id)}`;
  return `<section id="approval-card-${id}" class="approval-card ${display.expanded ? 'expanded' : ''}" data-approval-id="${id}" role="region" aria-labelledby="approval-title-${id}" tabindex="-1"><header class="approval-header"><h2 id="approval-title-${id}">${title}</h2><div class="approval-header-actions">${approvalHeader(state, id, icon)}</div></header><div class="approval-body">${approvalPreview(pending, escape, icon)}<details class="approval-details" ${display.details ? 'open' : ''}><summary id="approval-details-${id}" data-approval="details">${icon('chevron-right')}Details</summary><pre>${escape(pending.details)}</pre></details></div>${approvalMeta(state, pending, escape, icon)}<p class="approval-notice">${escape(pending.notice)}</p>${decisions}</section>`;
}

function setMenu(root, open, focus = false) {
  const menu = root.querySelector('.approval-menu');
  if (!menu) return;
  display.menu = open;
  menu.hidden = !open;
  const button = root.querySelector('[data-approval="menu"]');
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-expanded', String(open));
  button.setAttribute('aria-controls', menu.id);
  if (open) {
    const bounds = button.getBoundingClientRect();
    menu.style.width = `${Math.min(320, window.innerWidth - 16)}px`;
    menu.style.left = `${Math.max(8, Math.min(bounds.left, window.innerWidth - Math.min(320, window.innerWidth - 16) - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(bounds.top - 40, window.innerHeight - 48))}px`;
    if (focus) menu.querySelector('button').focus();
  } else if (focus) button.focus();
}

export function refreshApproval(root) {
  const card = root.querySelector('.approval-card');
  if (!card) return;
  card.classList.toggle('expanded', Boolean(display.expanded));
  const body = card.querySelector('.approval-body');
  body.scrollTop = display.scroll ?? 0;
  const expand = card.querySelector('[data-approval="expand"]');
  expand.hidden = !display.expanded && body.scrollHeight <= body.clientHeight + 1;
  const label = display.expanded ? 'Restore Confirmation Size' : 'Expand Confirmation Up';
  expand.title = label;
  expand.setAttribute('aria-label', label);
  expand.setAttribute('aria-expanded', String(Boolean(display.expanded)));
  expand.firstElementChild.className = `codicon codicon-${display.expanded ? 'screen-normal' : 'screen-full'}`;
  for (const button of card.querySelectorAll('button')) button.disabled = Boolean(display.sent);
  setMenu(card, Boolean(display.menu));
}

function setConfirm(card, open, focus = true, grant = 'write-session') {
  const confirm = card.querySelector('.approval-confirm');
  const decisions = card.querySelector('.approval-decisions');
  if (!confirm || !decisions) return;
  display.confirm = open;
  if (open) {
    display.confirmGrant = grant;
    display.menu = false;
    setMenu(card, false);
  }
  confirm.hidden = !open;
  decisions.hidden = open;
  if (!focus) return;
  if (open) confirm.querySelector('[data-approval="cancel-grant"]')?.focus();
  else card.querySelector('[data-approval="menu"]')?.focus();
}

function decision(card, action, send, grant) {
  if (display.sent) return;
  display.sent = true;
  display.menu = false;
  setConfirm(card, false, false);
  refreshApproval(card.parentElement);
  document.querySelector('#prompt')?.focus({ preventScroll: true });
  const message = { id: display.id, decision: action === 'allow' ? 'allow' : 'skip' };
  if (action === 'allow' && grant) message.grant = grant;
  send('approval', message);
}

function clickApproval(event, send) {
  const button = event.target.closest('[data-approval]');
  const card = button?.closest('.approval-card');
  if (!card) {
    const active = document.querySelector('.approval-card');
    if (active) setMenu(active, false);
    return;
  }
  if (button.disabled || display.sent || card.dataset.approvalId !== display.id) return;
  event.preventDefault();
  const actions = {
    allow: () => decision(card, 'allow', send),
    'allow-once': () => decision(card, 'allow', send),
    skip: () => decision(card, 'skip', send),
    close: () => decision(card, 'skip', send),
    menu: () => setMenu(card, !display.menu, true),
    settings: () => {
      setMenu(card, false, true);
      send('approvalSettings', { id: display.id });
    },
    'read-session': () => decision(card, 'allow', send, 'read-session'),
    'temp-write-session': () => decision(card, 'allow', send, 'temp-write-session'),
    'commands-session': () => {
      if (!display.confirm) setConfirm(card, true, true, 'commands-session');
    },
    'browser-session': () => {
      if (!display.confirm) setConfirm(card, true, true, 'browser-session');
    },
    'write-session': () => {
      if (!display.confirm) setConfirm(card, true, true, 'write-session');
    },
    'confirm-grant': () => decision(card, 'allow', send, display.confirmGrant ?? 'write-session'),
    'cancel-grant': () => setConfirm(card, false, true),
    expand: () => {
      display.expanded = !display.expanded;
      refreshApproval(card.parentElement);
    },
    details: () => {
      display.details = !display.details;
      card.querySelector('details').open = display.details;
      refreshApproval(card.parentElement);
    },
  };
  actions[button.dataset.approval]();
}

function menuItems(card) {
  return [...card.querySelectorAll('.approval-menu [role="menuitem"]')];
}

function nextMenuItem(items, key, current) {
  if (key === 'Home') return 0;
  if (key === 'End') return items.length - 1;
  if (key === 'ArrowDown') return current < 0 ? 0 : (current + 1) % items.length;
  return current <= 0 ? items.length - 1 : current - 1;
}

function menuNavigation(event, card) {
  if (!display.menu) return false;
  if (event.key === 'Tab') {
    setMenu(card, false, true);
    return false;
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return false;
  const items = menuItems(card);
  if (!items.length) return false;
  event.preventDefault();
  items[nextMenuItem(items, event.key, items.indexOf(document.activeElement))].focus();
  return true;
}

function menuKey(event, card) {
  const opener = card.querySelector('[data-approval="menu"]');
  if (!opener) return false;
  if (['ArrowDown', 'ArrowUp'].includes(event.key) && event.target === opener) {
    event.preventDefault();
    setMenu(card, true, true);
    return true;
  }
  return menuNavigation(event, card);
}

function keyApproval(event) {
  const card = document.querySelector('.approval-card');
  if (!card || menuKey(event, card)) return;
  if (event.key !== 'Escape') return;
  if (display.menu) setMenu(card, false, true);
  else if (display.confirm) setConfirm(card, false, true);
  else if (display.expanded) {
    display.expanded = false;
    refreshApproval(card.parentElement);
  } else if (display.details) {
    display.details = false;
    card.querySelector('details').open = false;
    card.querySelector('summary').focus();
  } else return;
  event.preventDefault();
  event.stopImmediatePropagation();
}

export function bindApprovals(send) {
  document.addEventListener('click', (event) => clickApproval(event, send));
  document.addEventListener('keydown', keyApproval);
  window.addEventListener('resize', () => refreshApproval(document));
  document.addEventListener(
    'scroll',
    (event) => {
      if (event.target.classList?.contains('approval-body'))
        display.scroll = event.target.scrollTop;
    },
    true,
  );
}
