import assert from 'node:assert/strict';

export const OPENROUTER_MODELS = 'https://openrouter.ai/api/v1/models';
const MAX_BODY_BYTES = 2 * 1024 * 1024;

export function openRouterModel(selector) {
  if (!selector.startsWith('openrouter/')) return undefined;
  const id = selector.slice('openrouter/'.length);
  return /^(?:[A-Za-z0-9._-]+\/)?[A-Za-z0-9._-]+(?::[A-Za-z0-9._-]+)?$/.test(id) ? id : undefined;
}

function price(value) {
  const number = typeof value === 'string' ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) && number >= 0 ? number : undefined;
}

export function inspectOpenRouterModel(catalog, selector) {
  const id = openRouterModel(selector);
  assert.ok(id, 'A public OpenRouter model selector is required.');
  assert.ok(catalog && Array.isArray(catalog.data), 'OpenRouter catalog is malformed.');
  const model = catalog.data.find((entry) => entry?.id === id);
  assert.ok(model, `OpenRouter model ${id} is unavailable.`);
  const prompt = price(model.pricing?.prompt);
  const completion = price(model.pricing?.completion);
  const free = prompt === 0 && completion === 0;
  const tools = Array.isArray(model.supported_parameters)
    ? model.supported_parameters.includes('tools')
    : false;
  const images = Array.isArray(model.architecture?.input_modalities)
    ? model.architecture.input_modalities.includes('image')
    : false;
  return {
    id,
    name: typeof model.name === 'string' ? model.name : id,
    contextLength: model.context_length,
    promptPrice: prompt,
    completionPrice: completion,
    free,
    tools,
    images,
  };
}

export async function loadOpenRouterCatalog(fetchImpl = fetch) {
  const response = await fetchImpl(OPENROUTER_MODELS, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  });
  assert.ok(response.ok, `OpenRouter catalog request failed (${response.status}).`);
  const text = await response.text();
  assert.ok(Buffer.byteLength(text) <= MAX_BODY_BYTES, 'OpenRouter catalog response is too large.');
  let catalog;
  try {
    catalog = JSON.parse(text);
  } catch {
    throw new Error('OpenRouter catalog returned invalid JSON.');
  }
  assert.ok(catalog && Array.isArray(catalog.data), 'OpenRouter catalog is malformed.');
  return catalog;
}

export function freeModel(environment = process.env) {
  return environment.VS_OMP_LIVE_FREE === '1';
}
