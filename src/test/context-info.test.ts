import test from 'node:test';
import assert from 'node:assert/strict';
import { click, element, update } from './webview-setup.js';

test('Session Info shows the requested compaction threshold apart from the model context window', () => {
  update({
    context: { used: 50, size: 100 },
    compactionThresholdTokens: 256000,
  });
  click('context');
  assert.match(element('.context-numbers').textContent!, /50 \/ 100 tokens/);
  assert.match(element('.context-numbers').textContent!, /50%/);
  assert.equal(element('.context-progress').getAttribute('max'), '100');
  assert.equal(element('.context-progress').getAttribute('value'), '50');
  assert.match(element('.context-details').textContent!, /Auto-compacts at256,000 tokens/);
  assert.match(
    element('.context-popover .context-note').textContent!,
    /OMP still caps at the model window/,
  );
  click('context');

  for (const compactionThresholdTokens of [undefined, -1, 0, 1.5, Number.NaN, '256000']) {
    update({ compactionThresholdTokens });
    click('context');
    assert.doesNotMatch(element('.context-popover').textContent!, /Auto-compacts at/);
    click('context');
  }
});

test('Session Info shows percentage and compaction budgets without inventing a token threshold', () => {
  update({
    context: { used: 50, size: 100 },
    compactionThresholdPercent: 80,
    compactionKeepRecentTokens: 32000,
    compactionReserveTokens: 16384,
  });
  click('context');
  const details = element('.context-details').textContent!;
  assert.match(details, /Auto-compacts at80%/);
  assert.match(details, /Keeps recent32,000 tokens/);
  assert.match(details, /Reserve floor16,384 tokens/);
  assert.doesNotMatch(details, /Auto-compacts at256,000 tokens/);
  click('context');
});
