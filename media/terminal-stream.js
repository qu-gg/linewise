const STUCK_AFTER_MS = 30_000;
const streams = new Map();
const owners = new Map();
const startedBlocks = new Map();
let turns = [];
let liveEnabled = true;
let ticker;

function finished(block) {
  return ['completed', 'failed', 'cancelled'].includes(block.status);
}

function runningBlock(turnId, blockId) {
  const turn = turns.find((candidate) => candidate.id === turnId);
  return turn?.blocks.find(
    (block) => block.id === blockId && block.kind === 'tool' && !finished(block) && !block.text,
  );
}

function prune() {
  if (!liveEnabled) {
    streams.clear();
    owners.clear();
    startedBlocks.clear();
    stopTicker();
    return;
  }
  for (const [terminalId, entry] of streams) {
    if (runningBlock(entry.turnId, entry.blockId)) continue;
    streams.delete(terminalId);
    startedBlocks.delete(entry.blockId);
    if (owners.get(entry.blockId) === terminalId) owners.delete(entry.blockId);
  }
  if (!streams.size) stopTicker();
}

function paneFor(blockId) {
  return [...document.querySelectorAll('[data-terminal-block]')].find(
    (candidate) => candidate.dataset.terminalBlock === blockId,
  );
}

function detailsFor(blockId) {
  return paneFor(blockId)?.closest('[data-terminal-block]');
}

function elapsedLabel(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function startedFor(blockId, details) {
  const stamp = Number(details?.dataset.started);
  if (Number.isFinite(stamp) && stamp > 0) return stamp;
  if (!startedBlocks.has(blockId)) startedBlocks.set(blockId, Date.now());
  return startedBlocks.get(blockId);
}

function renderCommand(entry) {
  const details = detailsFor(entry.blockId);
  if (!details || !entry.command) return;
  const heading = details.querySelector('.terminal-heading code');
  if (heading && details.dataset.terminalCommand !== '1') {
    heading.textContent = entry.command;
    heading.title = entry.command;
  }
  let target = details.querySelector('summary .tool-target');
  if (target) {
    target.textContent = entry.command;
    target.title = entry.command;
    return;
  }
  const action = details.querySelector('summary .tool-action');
  if (!action) return;
  target = document.createElement('code');
  target.className = 'tool-target';
  target.textContent = entry.command;
  target.title = entry.command;
  action.after(target);
}

function renderClock(blockId, details, lastOutputAt, running = true) {
  const pane = details.querySelector('.terminal-pane');
  if (!pane) return;
  const start = startedFor(blockId, details);
  const elapsed = Math.max(0, Date.now() - start);
  const elapsedNode = pane.querySelector('[data-terminal-elapsed]');
  if (elapsedNode) elapsedNode.textContent = `elapsed ${elapsedLabel(elapsed)}`;
  const quiet = lastOutputAt ? Date.now() - lastOutputAt : elapsed;
  const ageNode = pane.querySelector('[data-terminal-age]');
  if (ageNode)
    ageNode.textContent = lastOutputAt
      ? `last output ${Math.max(0, Math.floor(quiet / 1000))}s ago`
      : 'no output yet';
  details.classList.toggle('stuck', running && quiet >= STUCK_AFTER_MS);
  const status = details.querySelector('summary .tool-status');
  if (status && running) status.textContent = `Running ${elapsedLabel(elapsed)}`;
}

function renderMeta(entry) {
  const details = detailsFor(entry.blockId);
  if (details) renderClock(entry.blockId, details, entry.lastOutputAt, entry.running);
}

function apply(entry) {
  const pane = paneFor(entry.blockId);
  const output = pane?.querySelector('.tool-output');
  if (!output) return;
  const follow = output.scrollHeight - output.scrollTop - output.clientHeight <= 2;
  output.textContent = entry.output || (entry.running ? 'Running...' : 'No output.');
  if (follow) output.scrollTop = output.scrollHeight;
  for (const badge of pane.querySelectorAll('.terminal-live')) badge.hidden = !entry.running;
  for (const badge of pane.querySelectorAll('.terminal-truncated')) badge.hidden = !entry.truncated;
  renderCommand(entry);
  renderMeta(entry);
}

function refreshCards() {
  for (const details of document.querySelectorAll('.terminal-tool.status-running')) {
    const blockId = details.dataset.terminalBlock;
    if (blockId && !owners.has(blockId)) renderClock(blockId, details);
  }
  for (const details of document.querySelectorAll('.tool.status-running[data-tool-started]')) {
    const start = Number(details.dataset.toolStarted);
    if (!Number.isFinite(start) || start <= 0) continue;
    const elapsed = Math.max(0, Date.now() - start);
    const status = details.querySelector('summary .tool-status');
    if (status) status.textContent = `Running ${elapsedLabel(elapsed)}`;
    details.classList.toggle('stuck', elapsed >= STUCK_AFTER_MS);
  }
}

function refresh() {
  const cards = document.querySelectorAll(
    '.terminal-tool.status-running, .tool.status-running[data-tool-started]',
  );
  if (!streams.size && !cards.length) {
    stopTicker();
    return;
  }
  for (const entry of streams.values()) renderMeta(entry);
  refreshCards();
}

function ensureTicker() {
  if (ticker !== undefined) return;
  ticker = setInterval(refresh, 1000);
  ticker.unref?.();
}

function stopTicker() {
  if (ticker === undefined) return;
  clearInterval(ticker);
  ticker = undefined;
}

function entryFrom(data) {
  const text = ['terminalId', 'turnId', 'blockId', 'command', 'output'];
  if (text.some((field) => typeof data[field] !== 'string')) return;
  if (data.output.length > 262_144) return;
  if (typeof data.truncated !== 'boolean' || typeof data.running !== 'boolean') return;
  return {
    terminalId: data.terminalId,
    turnId: data.turnId,
    blockId: data.blockId,
    command: data.command,
    output: data.output,
    truncated: data.truncated,
    running: data.running,
  };
}

function outputStamp(entry, previous) {
  if (!entry.output) return previous?.lastOutputAt;
  if (!previous || previous.output !== entry.output) return Date.now();
  return previous.lastOutputAt ?? Date.now();
}

function accept(data) {
  const entry = entryFrom(data);
  if (!liveEnabled || !entry || !runningBlock(entry.turnId, entry.blockId)) return;
  const previous = streams.get(entry.terminalId);
  const record = { ...entry, lastOutputAt: outputStamp(entry, previous) };
  streams.set(entry.terminalId, record);
  owners.set(entry.blockId, entry.terminalId);
  apply(record);
  if (record.running) ensureTicker();
}

function replaceState(state) {
  liveEnabled = state?.connected !== false && state?.busy !== false;
  turns = Array.isArray(state?.turns)
    ? state.turns.filter((turn) => Array.isArray(turn?.blocks))
    : [];
  prune();
  for (const entry of streams.values()) apply(entry);
  queueMicrotask(() => {
    refresh();
    if (document.querySelector('.terminal-tool.status-running, [data-tool-started]'))
      ensureTicker();
  });
}

export function liveFor(blockId) {
  const terminalId = owners.get(blockId);
  return terminalId === undefined ? undefined : streams.get(terminalId);
}

export function bindTerminalStream() {
  window.addEventListener('message', (event) => {
    if (event.data?.v !== 1) return;
    if (event.data.type === 'state') replaceState(event.data.state);
    else if (event.data.type === 'terminalStream') accept(event.data);
  });
}

// The activity renderer imports this module; binding here keeps main.js within its line budget.
bindTerminalStream();
