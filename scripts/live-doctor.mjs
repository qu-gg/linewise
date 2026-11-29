#!/usr/bin/env node
import assert from 'node:assert/strict';
import { liveSettings } from './live-guard.mjs';
import {
  freeModel,
  inspectOpenRouterModel,
  loadOpenRouterCatalog,
  openRouterModel,
} from './live-models.mjs';

const limits = liveSettings();
assert.ok(
  openRouterModel(limits.model),
  'live:doctor currently checks exact OpenRouter models; set VS_OMP_LIVE_MODEL=openrouter/...',
);
const catalog = await loadOpenRouterCatalog();
const model = inspectOpenRouterModel(catalog, limits.model);
if (freeModel()) assert.equal(model.free, true, 'Requested free model is not free in the catalog.');
if (process.env.VS_OMP_LIVE_REQUIRE_TOOLS === '1')
  assert.equal(model.tools, true, 'Requested model does not advertise tool calling.');
if (process.env.VS_OMP_LIVE_REQUIRE_IMAGES === '1')
  assert.equal(model.images, true, 'Requested model does not advertise image input.');

console.log(
  `PASS: ${model.id} (${model.free ? 'free' : `${model.promptPrice}/${model.completionPrice}`}); context ${String(model.contextLength)}; tools=${model.tools}; images=${model.images}`,
);
