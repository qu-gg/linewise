import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LIVE_SCENARIOS,
  scenario,
  selectScenarios,
  unsupportedCapability,
} from '../scripts/live-scenarios.mjs';
import { parseArgs } from '../scripts/live-matrix.mjs';

const environment = { VS_OMP_LIVE_MODEL: 'github-copilot/gpt-6-luna' };

test('live scenarios are unique, tiered, and complete', () => {
  const ids = LIVE_SCENARIOS.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(LIVE_SCENARIOS.every((item) => [0, 1, 2, 3].includes(item.tier)));
  assert.equal(scenario('readout').tier, 0);
  assert.equal(scenario('mixed-history').tier, 3);
  assert.throws(() => scenario('missing'), /Unknown live scenario/);
});

test('live selection defaults, smoke, tiers, and explicit cases are bounded', () => {
  assert.deepEqual(selectScenarios([], environment).ids, [
    'readout',
    'outside',
    'questions',
    'mixed-questions',
    'editor',
    'image-formats',
  ]);
  const smoke = selectScenarios(['--smoke'], environment);
  assert.ok(smoke.ids.includes('readout'));
  assert.ok(smoke.ids.includes('outside'));
  assert.ok(smoke.ids.includes('editor'));
  assert.equal(smoke.ids.includes('questions'), false);
  assert.equal(smoke.ids.includes('image-formats'), false);
  const free = selectScenarios(['--tier', 'free'], environment);
  assert.equal(free.modelTier, 'free');
  assert.ok(free.ids.every((id) => scenario(id).tier <= 1));
  const capability = selectScenarios(['--tier=capability'], environment);
  assert.equal(capability.modelTier, 'capability');
  assert.ok(capability.ids.every((id) => scenario(id).tier === 2));
  assert.deepEqual(selectScenarios(['--cases=readout,editor'], environment).ids, [
    'readout',
    'editor',
  ]);
  const all = selectScenarios(['--all'], environment);
  assert.equal(new Set(all.ids).size, all.ids.length);
  assert.ok(all.ids.includes('all'));
  assert.throws(() => selectScenarios(['--tier=unknown'], environment), /Unknown live tier/);
  assert.throws(() => selectScenarios(['--cases=missing'], environment), /Unknown live scenario/);
});

test('live model capability filtering avoids false tool or image passes', () => {
  assert.equal(unsupportedCapability({ tools: false }, 'readout'), 'tools');
  assert.equal(unsupportedCapability({ images: false }, 'image-context'), 'images');
  assert.equal(unsupportedCapability({ tools: true, images: false }, 'readout'), undefined);
  assert.equal(unsupportedCapability(undefined, 'readout'), undefined);
});

test('live matrix options are explicit and reject unknown flags or duplicate models', () => {
  const parsed = parseArgs(['--models=a,b', '--tier', 'free'], environment);
  assert.deepEqual(parsed.models, ['a', 'b']);
  assert.equal(parsed.selection.modelTier, 'free');
  assert.deepEqual(parseArgs(['--model', 'a'], {}).models, ['a']);
  assert.throws(() => parseArgs(['--unknown'], environment), /Unknown live matrix option/);
  assert.throws(() => parseArgs(['--models=a,a'], environment), /unique list/);
  assert.throws(() => parseArgs([], {}), /model selector is required/);
});
