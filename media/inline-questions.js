import { questionMarkup } from './questions.js';

export function inlineTurnBody(current, details, state, ui, activity) {
  const parts = [];
  let blocks = [];
  let anchored = false;
  const flush = () => {
    if (!blocks.length) return;
    parts.push({ blocks });
    blocks = [];
  };
  for (const block of details) {
    const markup = questionMarkup(block, state, ui);
    if (!markup) {
      blocks.push(block);
      continue;
    }
    anchored = true;
    flush();
    parts.push({ markup });
  }
  flush();
  if (!anchored) return activity(details);
  let index = 0;
  return parts
    .map((part) => {
      if (part.markup) return part.markup;
      const first = index++ === 0;
      return activity(part.blocks, {
        key: `${current.id}:activity:${part.blocks[0].id}`,
        showTiming: first,
        showDiff: first,
      });
    })
    .join('');
}
