import { WIDE_QUERY } from './sessions.js';

export function followTranscript(transcript) {
  return (
    !transcript || transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 60
  );
}

export function statusBanner(message, icon, escape) {
  return message
    ? `<div class="attention">${icon('warning')}<span>${escape(message)}</span></div>`
    : '';
}

export function chatFrame({ wide, header, banner, manager, sidebar, transcript, footer }) {
  return wide
    ? `<div class="chat-shell"><div class="chat-pane">${header}${banner}${transcript}${footer}</div>${sidebar}</div>`
    : `${header}${banner}${manager}${transcript}${footer}`;
}

function footerMarkup(html) {
  return html.replace(/(<textarea\b[^>]*>)[\s\S]*?(<\/textarea>)/g, '$1$2');
}

function sameFooter(oldFooter, newFooter) {
  return footerMarkup(oldFooter.outerHTML) === footerMarkup(newFooter.outerHTML);
}

function clearChildrenExcept(container, keep) {
  for (const child of [...container.childNodes]) if (child !== keep) child.remove();
}

function replaceChildrenExcept(container, keep, source, skip) {
  clearChildrenExcept(container, keep);
  for (const child of [...source.children]) if (child !== skip) container.insertBefore(child, keep);
}

function syncTextareas(oldFooter, newFooter) {
  const oldFields = [...oldFooter.querySelectorAll('textarea')];
  const newFields = [...newFooter.querySelectorAll('textarea')];
  for (const [index, field] of oldFields.entries()) {
    const next = newFields[index];
    if (next && field.value !== next.value) field.value = next.value;
  }
}

function applyWideFrame(app, holder, oldFooter) {
  const shell = app.querySelector('.chat-shell');
  const pane = shell?.querySelector('.chat-pane');
  const nextShell = holder.querySelector('.chat-shell');
  const nextPane = nextShell?.querySelector('.chat-pane');
  if (!shell || !pane || !nextShell || !nextPane || oldFooter.parentElement !== pane) return false;
  replaceChildrenExcept(pane, oldFooter, nextPane, nextPane.querySelector('footer'));
  clearChildrenExcept(shell, pane);
  for (const child of [...nextShell.children]) if (child !== nextPane) shell.append(child);
  shell.className = nextShell.className;
  pane.className = nextPane.className;
  clearChildrenExcept(app, shell);
  return true;
}

function applyFlatFrame(app, holder, oldFooter, newFooter) {
  if (oldFooter.parentElement !== app) return false;
  replaceChildrenExcept(app, oldFooter, holder, newFooter);
  return true;
}

export function canPreserveFooter(manager, wide, renderedWide) {
  return !manager && document.hasFocus() && renderedWide === wide;
}

export function applyChatFrame(app, html, preserveFooter) {
  const holder = document.createElement('div');
  holder.innerHTML = html;
  const newFooter = holder.querySelector('footer');
  const oldFooter = preserveFooter ? app.querySelector('footer') : null;
  if (!oldFooter || !newFooter || !sameFooter(oldFooter, newFooter)) {
    app.innerHTML = html;
    return false;
  }
  syncTextareas(oldFooter, newFooter);
  const applied = holder.querySelector('.chat-shell')
    ? applyWideFrame(app, holder, oldFooter)
    : applyFlatFrame(app, holder, oldFooter, newFooter);
  if (applied) return true;
  app.innerHTML = html;
  return false;
}

export function removeChatSurface() {
  document.querySelector('.transcript')?.remove();
  document.querySelector('#composer')?.closest('footer')?.remove();
}

export function restoreTranscript(transcript, follow, scroll, dockScroll) {
  transcript.scrollTop = follow ? transcript.scrollHeight : scroll;
  const dock = document.querySelector('.dock-sections');
  if (dock) dock.scrollTop = dockScroll;
}

export function watchLayout(render, remember) {
  if (typeof window.matchMedia !== 'function') return;
  window.matchMedia(WIDE_QUERY).addEventListener?.('change', () => {
    render();
    remember();
  });
}
