export function createReviewHeader({ document, editor, host, getState }) {
  const reviewHeader = document.getElementById('review-header');
  const reviewTitle = document.getElementById('review-title');
  const reviewPosition = document.getElementById('review-position');
  const previousChange = document.querySelector('[data-review-nav="previous"]');
  const nextChange = document.querySelector('[data-review-nav="next"]');
  const openDiff = document.querySelector('[data-review-action="openDiff"]');
  let activeHunk = 0;

  function indexForLine(line) {
    const hunks = getState()?.hunks ?? [];
    let index = 0;
    for (let candidate = 0; candidate < hunks.length; candidate++)
      if (hunks[candidate].line <= line) index = candidate;
    return index;
  }

  function setLine(line) {
    if (Number.isSafeInteger(line) && line > 0) activeHunk = indexForLine(line);
  }

  function disable(element, value) {
    if (element) element.disabled = value;
  }

  function sync(line) {
    setLine(line);
    const state = getState();
    if (!reviewHeader) return;
    const hunks = state?.hunks ?? [];
    const visible = Boolean(state?.pending && hunks.length);
    reviewHeader.hidden = !visible;
    if (!visible) return;
    reviewTitle.textContent = state.name ?? 'Linewise Changes';
    reviewPosition.textContent = `${activeHunk + 1} of ${hunks.length}`;
    disable(previousChange, hunks.length < 2);
    disable(nextChange, hunks.length < 2);
    disable(openDiff, false);
  }
  function select(index) {
    const hunks = getState()?.hunks ?? [];
    if (!hunks.length) return;
    activeHunk = ((index % hunks.length) + hunks.length) % hunks.length;
    const model = editor.getModel();
    const line = Math.min(Math.max(1, hunks[activeHunk].line), model.getLineCount());
    editor.setPosition({ lineNumber: line, column: 1 });
    editor.revealLineInCenter(line);
    sync();
  }

  previousChange?.addEventListener('click', () => select(activeHunk - 1));
  nextChange?.addEventListener('click', () => select(activeHunk + 1));
  openDiff?.addEventListener('click', () => {
    const state = getState();
    if (!state) return;
    host.postMessage({
      type: 'openDiff',
      changeId: state.changeId,
      revision: state.revision,
    });
  });

  function cursor(line) {
    const state = getState();
    if (!state?.hunks?.length) return;
    const index = indexForLine(line);
    if (index !== activeHunk) {
      activeHunk = index;
      sync();
    }
  }

  return { sync, select, cursor };
}
