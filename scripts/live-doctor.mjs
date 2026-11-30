import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { liveSettings } from './live-guard.mjs';
import {
  freeModel,
  inspectOpenRouterModel,
  loadOpenRouterCatalog,
  openRouterModel,
} from './live-models.mjs';
import { displayMode, displayTools } from './test-display.mjs';

function ompModels() {
  const output = execFileSync(process.env.OMP_EXECUTABLE || 'omp', ['models', '--json'], {
    encoding: 'utf8',
    maxBuffer: 2 * 1024 * 1024,
    timeout: 15_000,
  });
  const catalog = JSON.parse(output);
  assert.ok(Array.isArray(catalog.models), 'OMP models output is malformed.');
  return catalog.models;
}

function ompModel(models, selector) {
  const model = models.find((entry) => entry?.selector === selector);
  assert.ok(model, `Model is not available through OMP: ${selector}`);
  return {
    id: model.selector,
    name: typeof model.name === 'string' ? model.name : model.selector,
    contextLength: model.contextWindow,
    free: false,
    tools: undefined,
    images: Array.isArray(model.input) ? model.input.includes('image') : undefined,
    pricingStatus: model.pricingStatus,
  };
}

function checkDisplay() {
  if (process.platform !== 'linux' || process.env.VS_OMP_TEST_DISPLAY_ACTIVE === '1') return;
  if (displayMode() === 'quiet') displayTools();
}

const limits = liveSettings({ ...process.env, VS_OMP_LIVE_TESTS: '1' });
checkDisplay();
const catalogModel = openRouterModel(limits.model);
const omp = ompModel(ompModels(), limits.model);
const model = catalogModel
  ? inspectOpenRouterModel(await loadOpenRouterCatalog(), limits.model)
  : omp;
if (freeModel()) assert.equal(model.free, true, 'Requested free model is not free in the catalog.');
if (process.env.VS_OMP_LIVE_REQUIRE_TOOLS === '1')
  assert.equal(model.tools, true, 'Requested model does not advertise tool calling.');
if (process.env.VS_OMP_LIVE_REQUIRE_IMAGES === '1')
  assert.equal(model.images, true, 'Requested model does not advertise image input.');
const cost = model.free
  ? 'free'
  : model.promptPrice === undefined
    ? `pricing ${model.pricingStatus ?? 'unknown'}`
    : `${model.promptPrice}/${model.completionPrice} per token`;
console.log(
  `PASS: ${model.id} (${cost}); context ${String(model.contextLength)}; tools=${model.tools ?? 'unknown'}; images=${model.images ?? 'unknown'}`,
);
