import { markdown } from './markdown.js';
import { liveFor } from './terminal-stream.js';

const toolStates = {
  completed: { key: 'passed', label: 'Passed', icon: 'pass' },
  failed: { key: 'failed', label: 'Failed', icon: 'error' },
  cancelled: { key: 'cancelled', label: 'Cancelled', icon: 'close' },
  blocked: { key: 'blocked', label: 'Blocked', icon: 'warning' },
  skipped: { key: 'skipped', label: 'Skipped', icon: 'circle-slash' },
  denied: { key: 'denied', label: 'Denied', icon: 'error' },
};

export function toolStatus(block, turn) {
  const known = toolStates[block.status];
  if (known) return known;
  if (turn && ['failed', 'cancelled'].includes(turn.status)) return toolStates.cancelled;
  return { key: 'running', label: 'Running', icon: 'loading codicon-modifier-spin' };
}

function memoryInput(block) {
  if (!block.input) return undefined;
  try {
    const parsed = JSON.parse(block.input);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function memoryTool(block) {
  const name = (block.toolName ?? block.title ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  return name === 'retain' || name === 'memory_edit' ? name : undefined;
}
function memoryVisual(block, kind) {
  const input = memoryInput(block);
  const action =
    kind === 'retain'
      ? 'Retained'
      : input?.op === 'forget'
        ? 'Forgot memory'
        : input?.op === 'invalidate'
          ? 'Invalidated memory'
          : 'Updated memory';
  return {
    kind: 'memory',
    icon: 'database',
    action,
    target: kind === 'memory_edit' && typeof input?.id === 'string' ? input.id : '',
  };
}

function toolTarget(block) {
  if (block.command) return block.command;
  if (!block.input) return '';
  try {
    const input = JSON.parse(block.input);
    for (const field of ['path', 'file_path', 'filePath', 'pattern', 'query', 'url', 'command']) {
      if (input[field] != null) return input[field];
    }
    return '';
  } catch {
    return block.input;
  }
}

function searchKind(kind) {
  return /glob|file|find|list/.test(kind) ? 'files' : 'text';
}

function toolLabel(block) {
  return block.toolName ?? block.title ?? 'Tool';
}

function toolKind(block) {
  if (block.toolKind === 'execute') return 'execute';
  return toolLabel(block)
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

export function toolVisual(block) {
  const name = toolLabel(block);
  const kind = toolKind(block);
  if (kind === 'execute' || /bash|terminal|shell/.test(kind))
    return { kind: 'command', icon: 'terminal', action: 'Ran', target: block.command };
  if (kind === 'retain' || kind === 'memory_edit') return memoryVisual(block, kind);
  if (/read|open|view/.test(kind))
    return { kind: 'read', icon: 'file', action: 'Read', target: toolTarget(block) };
  if (/search|grep|glob|find/.test(kind))
    return {
      kind: 'search',
      searchKind: searchKind(kind),
      icon: 'search',
      action: 'Searched',
      target: toolTarget(block),
    };
  if (/edit|write|rename|notebook|code_action/.test(kind))
    return { kind: 'edit', icon: 'edit', action: 'Edited', target: toolTarget(block) };
  if (/fetch|browser|web/.test(kind))
    return { kind: 'other', icon: 'globe', action: 'Fetched', target: toolTarget(block) };
  return { kind: 'other', icon: 'tools', action: name, target: toolTarget(block) };
}

function timestamp(block, escape) {
  const date = new Date(block.receivedAt ?? NaN);
  if (Number.isNaN(date.getTime())) return '<span>Timestamp not recorded</span>';
  const day = 86_400_000;
  const delta = Date.now() - date.getTime();
  let label;
  if (Math.abs(delta) < day)
    label = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(date);
  else if (Math.abs(delta) < 7 * day)
    label = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }).format(
      -Math.round(delta / day),
      'day',
    );
  else label = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(date);
  return `<time datetime="${date.toISOString()}">${escape(label)}</time>`;
}

export function outputMeta(block, { escape, className = 'output-metadata' }) {
  return `<div class="${className}">${timestamp(block, escape)}<span>${escape(block.model ?? 'Model not recorded')}</span></div>`;
}

export function modelOutput(block, className, { escape, showMetadata = true }) {
  const label = className.split(' ').includes('answer') ? 'Assistant answer' : 'Model output';
  return `<div class="model-output ${className}" data-focus="${escape(block.id)}" tabindex="0" role="group" aria-label="${label}"><div class="markdown">${markdown(block.text)}</div>${showMetadata ? outputMeta(block, { escape }) : ''}</div>`;
}

function thoughtActivity(block, current, { escape, icon, expanded }) {
  const thinking = current.status === 'running' && current.blocks.at(-1) === block;
  const label = thinking ? 'Thinking' : 'Thought';
  return `<details class="thought status-${thinking ? 'running' : 'passed'}" data-disclosure="${escape(block.id)}" ${(expanded[block.id] ?? thinking) ? 'open' : ''}><summary>${icon(thinking ? 'loading codicon-modifier-spin' : 'lightbulb')}<span class="thought-label">${label}</span>${thinking ? '<span class="tool-status running">In progress</span>' : ''}</summary>${modelOutput(block, '', { escape })}</details>`;
}

function failureLine(block, escape, icon) {
  if (block.status !== 'failed') return '';
  return `<div class="failure tool-failure" role="status">${icon('warning')}<span>${escape(block.toolName ?? block.title ?? 'Tool')} failed</span></div>`;
}

function terminalControls(running, icon) {
  return running
    ? `<button type="button" class="icon-button terminal-controls" data-action="terminals" aria-label="Stop or Reveal Owned Terminal" title="Owned Terminals">${icon('terminal')}</button>`
    : '';
}

function terminalBadges(live, running, icon) {
  const streaming = `<span class="terminal-live" ${live?.running ? '' : 'hidden'}>Live</span><span class="terminal-truncated" ${live?.truncated ? '' : 'hidden'}>Truncated</span>`;
  return `${streaming}${terminalControls(running, icon)}`;
}

function terminalText(block, live, running) {
  if (live) return live.output || (live.running ? 'Running...' : 'No output.');
  return block.text || (running ? 'Running...' : 'No output.');
}

function elapsedLabel(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function toolIntentLabel(intent, escape) {
  return intent ? `<span class="tool-intent">${escape(intent)}</span>` : '';
}

function toolSummary(
  visual,
  status,
  { escape, icon, controls = '', target = visual.target, placeholder = false, intent },
) {
  const targetHtml =
    target || placeholder
      ? `<code class="tool-target" title="${escape(target ?? '')}">${escape(target ?? '')}</code>`
      : '';
  const intentHtml = toolIntentLabel(intent, escape);
  const state = `<span class="tool-status ${status.key}"${status.key === 'passed' ? ' hidden' : ''}>${status.label}</span>`;
  const label = `${visual.action}${visual.target ? ` ${visual.target}` : ''}: ${status.label}`;
  return `<summary aria-label="${escape(label)}">${icon(visual.icon)}<span class="tool-action">${escape(visual.action)}</span>${targetHtml}${intentHtml}${controls}${state}</summary>`;
}

function terminalCommand(block) {
  if (block.command) return block.command;
  if (typeof block.input === 'string') {
    try {
      const input = JSON.parse(block.input);
      if (typeof input.action === 'string' && typeof input.jobId === 'string')
        return `${input.action} job ${input.jobId.slice(0, 8)}`;
    } catch {
      // Not a job control payload.
    }
  }
  return block.title ?? '';
}

function terminalActivity(block, { escape, icon, itemButton, expanded }, turn) {
  const status = toolStatus(block, turn);
  const visual = toolVisual(block);
  const running = status.key === 'running';
  const live = running ? liveFor(block.id) : undefined;
  const command = escape(terminalCommand(block));
  const open = expanded[block.id] ?? running;
  const output = escape(terminalText(block, live, running));
  const started = block.receivedAt ?? '';
  const elapsed = block.receivedAt ? elapsedLabel(Date.now() - block.receivedAt) : '0:00';
  const meta = running
    ? `<div class="terminal-meta" data-terminal-meta><span data-terminal-elapsed>elapsed ${elapsed}</span><span class="terminal-meta-sep">·</span><span data-terminal-age>no output yet</span></div>`
    : '';
  const summary = toolSummary(visual, status, {
    escape,
    icon,
    controls: terminalControls(running, icon),
    placeholder: running,
    intent: block.intent,
  });
  return `<details class="tool terminal-tool status-${status.key}" data-terminal-block="${escape(block.id)}" data-started="${escape(String(started))}" data-terminal-command="${block.command ? '1' : '0'}" data-tool-icon="${visual.icon}" data-disclosure="${escape(block.id)}" data-tool-status="${status.key}" ${open ? 'open' : ''}>${summary}<div class="terminal-pane" data-terminal-tool="${escape(block.id)}"><div class="terminal-heading">${icon('terminal')}<code>${command}</code>${terminalBadges(live, running, icon)}${itemButton('copyTool', 'copy', 'Copy Command Output', block.id)}</div>${meta}${failureLine(block, escape, icon)}<pre class="tool-output">${output}</pre></div></details>`; // keep terminal-pane/tool-output stable for live output
}

function browserClock(block, status) {
  const start = Number(block.receivedAt);
  if (
    block.toolName !== 'browser' ||
    status.key !== 'running' ||
    !Number.isFinite(start) ||
    start <= 0
  )
    return;
  return { start, shown: { ...status, label: `Running ${elapsedLabel(Date.now() - start)}` } };
}

function toolLocation(block, { escape, icon }) {
  if (!block.location?.path) return '';
  const label = `${block.location.path}${block.location.line ? `:${block.location.line}` : ''}`;
  return `<a class="tool-location" href="#file:${escape(label)}" title="${escape(label)}">${icon('go-to-file')}<span>${escape(label)}</span></a>`;
}

function toolActivity(block, { escape, icon, expanded }, turn) {
  const status = toolStatus(block, turn);
  const visual = toolVisual(block);
  const command = block.command ?? block.input;
  const open = expanded[block.id] ?? status.key === 'running';
  const clock = browserClock(block, status);
  const started = clock ? ` data-tool-started="${escape(String(clock.start))}"` : '';
  return `<details class="tool status-${status.key}" data-tool-icon="${visual.icon}" data-disclosure="${escape(block.id)}" data-tool-status="${status.key}"${started} ${open ? 'open' : ''}>${toolSummary(visual, clock?.shown ?? status, { escape, icon, intent: block.intent })}${failureLine(block, escape, icon)}${toolLocation(block, { escape, icon })}${command ? `<pre class="command">${escape(command)}</pre>` : ''}${block.text ? `<pre class="tool-output">${escape(block.text)}</pre>` : ''}</details>`;
}

const imageFormats = { 'image/png': 'PNG', 'image/jpeg': 'JPEG', 'image/webp': 'WebP' };

function imageActivity(block, { escape, icon }) {
  if (!block.image)
    return `<div class="image-note" role="note">${icon('warning')}<span>${escape(block.note ?? 'Image unavailable.')}</span></div>`;
  const alt = block.title?.trim() || 'Agent image';
  const format = imageFormats[block.image.mimeType] ?? block.image.mimeType;
  const source = `data:${block.image.mimeType};base64,${block.image.data}`;
  return `<figure class="agent-image" data-image-block="${escape(block.id)}"><img src="${source}" alt="${escape(alt)}"><figcaption><span class="image-caption"><strong>${escape(alt)}</strong><span>${escape(format)}</span></span><button type="button" class="image-open" data-action="openImage" data-id="${escape(block.id)}">${icon('link-external')}<span>Open</span></button></figcaption></figure>`;
}

const memoryOps = new Set(['update', 'forget', 'invalidate']);

function memoryItemCount(input) {
  const items = Array.isArray(input?.items) ? input.items.length : 0;
  return items || 1;
}

function memoryBlockCount(block) {
  const tool = memoryTool(block);
  if (!tool) return undefined;
  const input = memoryInput(block);
  if (tool === 'retain') return { retained: memoryItemCount(input) };
  return memoryOps.has(input?.op) ? { edit: input.op } : { change: 1 };
}

function memoryCounts(current) {
  const counts = { retained: 0, edits: { update: 0, forget: 0, invalidate: 0 }, changes: 0 };
  for (const block of current.blocks) {
    if (block.kind !== 'tool' || toolStatus(block).key !== 'passed') continue;
    const count = memoryBlockCount(block);
    if (!count) continue;
    if (count.retained) counts.retained += count.retained;
    else if (count.edit) counts.edits[count.edit] += 1;
    else counts.changes += 1;
  }
  return counts;
}

function memoryActivityText(current) {
  const { retained, edits, changes } = memoryCounts(current);
  const parts = [];
  if (retained) parts.push(`${retained} ${retained === 1 ? 'memory' : 'memories'} retained`);
  for (const [op, label] of [
    ['update', 'updated'],
    ['forget', 'forgotten'],
    ['invalidate', 'invalidated'],
  ]) {
    const count = edits[op];
    if (count) parts.push(`${count} ${count === 1 ? 'memory' : 'memories'} ${label}`);
  }
  if (changes) parts.push(`${changes} memory ${changes === 1 ? 'change' : 'changes'}`);
  return parts.join(' · ');
}

export function memoryActivity(current, { escape, icon }) {
  const text = memoryActivityText(current);
  if (!text) return '';
  return `<div class="memory-card" role="status" aria-label="Memory: ${escape(text)}"><span class="memory-icon">${icon('database')}</span><div class="memory-body"><strong>Memory</strong><span>${escape(text)}</span></div></div>`;
}

function compactionActivity(block, { escape, icon }) {
  const status =
    block.status === 'failed' ? 'failed' : block.status === 'cancelled' ? 'cancelled' : 'passed';
  return `<div class="compaction-card status-${status}" role="status"><span class="compaction-icon">${icon(status === 'failed' ? 'error' : 'history')}</span><div class="compaction-body"><strong>${escape(block.title ?? 'Context compaction')}</strong><span>${escape(block.text)}</span></div></div>`;
}

function noteActivity(block, { escape }) {
  return `<div class="note-block" role="note" aria-label="${escape(block.title ?? 'Note')}"><strong>${escape(block.title ?? 'Note')}</strong><div class="markdown">${markdown(block.text)}</div></div>`;
}

export function activity(block, current, ui) {
  if (block.kind === 'compaction') return compactionActivity(block, ui);
  if (block.kind === 'note') return noteActivity(block, ui);
  if (block.kind === 'text') return modelOutput(block, 'progress', ui);
  if (block.kind === 'thought') return thoughtActivity(block, current, ui);
  if (block.kind === 'plan')
    return `<div class="plan-block" role="group" aria-label="Plan"><pre class="plan">${ui.escape(block.text)}</pre></div>`;
  if (block.kind === 'image') return imageActivity(block, ui);
  return block.toolKind === 'execute'
    ? terminalActivity(block, ui, current)
    : toolActivity(block, ui, current);
}
