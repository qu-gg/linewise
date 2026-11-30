import assert from 'node:assert/strict';
import test from 'node:test';
import {
  freeModel,
  inspectOpenRouterModel,
  loadOpenRouterCatalog,
  openRouterModel,
} from '../scripts/live-models.mjs';

const model = {
  id: 'nvidia/nemotron-3.5-lightning:free',
  name: 'Nemotron Lightning',
  context_length: 1_000_000,
  pricing: { prompt: '0', completion: '0' },
  supported_parameters: ['tools'],
  architecture: { input_modalities: ['text'] },
};

test('OpenRouter selectors are exact and bounded', () => {
  assert.equal(openRouterModel('openrouter/nvidia/nemotron-3.5-lightning:free'), model.id);
  assert.equal(openRouterModel('openrouter/free'), 'free');
  for (const selector of [
    'automatic',
    'github-copilot/gpt-6-luna',
    'openrouter/',
    'openrouter/free@provider',
    'openrouter/free\n',
  ])
    assert.equal(openRouterModel(selector), undefined);
});

test('catalog inspection reports free/tool/vision capability without inference', () => {
  const catalog = { data: [model] };
  assert.deepEqual(
    inspectOpenRouterModel(catalog, 'openrouter/nvidia/nemotron-3.5-lightning:free'),
    {
      id: model.id,
      name: model.name,
      contextLength: 1_000_000,
      promptPrice: 0,
      completionPrice: 0,
      free: true,
      tools: true,
      images: false,
    },
  );
  assert.throws(
    () => inspectOpenRouterModel(catalog, 'openrouter/nvidia/missing:free'),
    /unavailable/,
  );
  assert.throws(() => inspectOpenRouterModel({}, 'openrouter/free'), /malformed/);
  assert.equal(freeModel({ VS_OMP_LIVE_FREE: '1' }), true);
  assert.equal(freeModel({}), false);
});

test('catalog loading is bounded and refuses malformed responses', async () => {
  const catalog = { data: [model] };
  const loaded = await loadOpenRouterCatalog(async () => new Response(JSON.stringify(catalog)));
  assert.deepEqual(loaded, catalog);
  await assert.rejects(
    loadOpenRouterCatalog(async () => new Response('not json', { status: 200 })),
    /invalid JSON/,
  );
  await assert.rejects(
    loadOpenRouterCatalog(async () => new Response('{}', { status: 503 })),
    /request failed/,
  );
});
