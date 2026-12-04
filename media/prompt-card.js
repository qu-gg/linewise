export function promptAbilities(current, { state, turns }) {
  const last = turns?.at(-1)?.id === current.id;
  const stopped = last && (current.status === 'cancelled' || current.status === 'failed');
  const local = Boolean(stopped && !current.history);
  return {
    local,
    edit: current.history ? Boolean(state.canHistory) : local,
    retry: stopped && (current.history ? Boolean(state.canHistory) : state.connected !== false),
    fork: Boolean(current.history) && Boolean(state.canHistory),
  };
}

function editorPrompt(editing, disabled, { state, escape, icon }) {
  const readonly = disabled ? ' readonly' : '';
  const cancel = editing.pending ? ' disabled' : '';
  const apply = disabled || !state.canHistory || !editing.text.trim() ? ' disabled' : '';
  return `<textarea id="history-prompt" aria-label="Edit Previous Prompt"${readonly}>${escape(editing.text)}</textarea><p class="history-note">Files and shared memory stay unchanged.</p><div class="edit-actions"><button type="button" class="text-button secondary" data-action="cancelEdit"${cancel}>Cancel</button><button type="button" class="text-button secondary" data-action="applyEdit"${apply}>${icon('arrow-up')}Send</button></div>`;
}

function promptActions(current, { editor, disabled, itemButton, ...ui }) {
  const abilities = promptAbilities(current, ui);
  if (editor || (!abilities.edit && !abilities.retry && !abilities.fork)) return '';
  const actions = [];
  if (abilities.edit)
    actions.push(itemButton('edit', 'edit', 'Edit and Continue', current.id, disabled));
  if (abilities.retry)
    actions.push(itemButton('retryTurn', 'refresh', 'Retry', current.id, disabled));
  if (abilities.fork)
    actions.push(
      itemButton('forkBefore', 'repo-forked', 'Fork Before This Prompt', current.id, disabled),
    );
  return `<div class="prompt-actions">${actions.join('')}</div>`;
}

export function promptRow(current, ui) {
  const { editing, working, escape, itemButton } = ui;
  const disabled = working() || Boolean(editing?.pending);
  const editor = editing?.id === current.id;
  const prompt = editor ? editorPrompt(editing, disabled, ui) : escape(current.prompt);
  const actions = promptActions(current, { ...ui, editor, disabled, itemButton });
  return `<div class="prompt-row" aria-label="Your prompt"><div class="user-message${editor ? ' editing' : ''}">${prompt}</div>${actions}</div>`;
}
