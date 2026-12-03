function statusLabel(status) {
  return status === 'running'
    ? 'Running'
    : status === 'failed'
      ? 'Failed'
      : status === 'stopped'
        ? 'Stopped'
        : 'Completed';
}

function transcriptLine(ui, item) {
  if (item.kind === 'tool') {
    return `<div class="child-tool"><span class="child-tool-name">${ui.escape(item.name ?? item.text)}</span><span class="child-tool-status">${ui.escape(statusLabel(item.status ?? 'completed'))}</span></div>`;
  }
  return `<div class="child-text">${ui.escape(item.text)}</div>`;
}

export function childrenPanel(current, ui) {
  const children = current.children ?? [];
  if (!children.length) return '';
  const entries = children
    .map((child) => {
      const key = `child:${child.id}`;
      const open = ui.expanded[key] ?? child.status === 'running';
      const name = child.name || child.agent || 'child';
      const transcript = child.transcript.length
        ? child.transcript.map((item) => transcriptLine(ui, item)).join('')
        : '<div class="child-empty">No transcript captured.</div>';
      return `<details class="child-entry" data-disclosure="${ui.escape(key)}" ${open ? 'open' : ''}><summary><span class="child-name">${ui.escape(name)}</span><span class="child-status status-${ui.escape(child.status)}">${ui.escape(statusLabel(child.status))}</span></summary><div class="child-transcript">${transcript}</div></details>`;
    })
    .join('');
  const running = children.filter((child) => child.status === 'running').length;
  return `<details class="child-roster" data-disclosure="children:${ui.escape(current.id)}" ${running ? 'open' : ''}><summary><span class="child-roster-label">Delegated children</span><span class="child-count">${children.length}</span></summary><div class="child-roster-body">${entries}</div></details>`;
}
