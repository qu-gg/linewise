import test from 'node:test';
import assert from 'node:assert/strict';
import { OpenRouterRoutes } from '../model-routes.js';

const endpoints = {
  data: {
    endpoints: [
      { provider_name: 'BaseTen', tag: 'baseten', status: 0 },
      { provider_name: 'BaseTen', tag: 'baseten/fast', status: 0 },
      { provider_name: 'Nebius', tag: 'nebius/fp4', status: 0 },
      { provider_name: 'Unavailable', tag: 'unavailable/fp8', status: -5 },
      { provider_name: 'Bad', tag: 'not a slug' },
    ],
  },
};
const catalog = {
  data: [
    {
      slug: 'deepseek/deepseek-v4.1-flash-1017',
      permaslug: 'deepseek/deepseek-v4.1-flash-20261017',
      endpoint: {
        model_variant_slug: 'deepseek/deepseek-v4.1-flash-1017',
        variant: 'standard',
      },
    },
  ],
};
const stats = {
  data: [
    { provider_slug: 'baseten', stats: { p50_throughput: 44 } },
    { provider_slug: 'nebius/fp4', stats: { p50_throughput: 88 } },
  ],
};
const deepseek = 'openrouter/deepseek/deepseek-v4.1-flash-1017';

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function mockFetch(options: { catalog?: unknown; stats?: unknown; endpoints?: unknown } = {}) {
  let endpointCalls = 0;
  const requested: string[] = [];
  const request: typeof fetch = async (input, init) => {
    const url = String(input);
    requested.push(url);
    assert.equal(init?.method, 'GET');
    assert.equal(init?.credentials, 'omit');
    assert.equal(init?.redirect, 'error');
    if (url.includes('/api/frontend/v1/public/catalog/catalog/models'))
      return json(options.catalog ?? { data: [] });
    if (url.includes('/api/frontend/v1/public/stats/endpoint'))
      return json(options.stats ?? { data: [] });
    endpointCalls++;
    return json(options.endpoints ?? { data: { endpoints: [] } });
  };
  return { request, requested, endpointCalls: () => endpointCalls };
}

test('provider fetch enriches endpoints and caches by model variant', async () => {
  const mock = mockFetch({ endpoints, catalog, stats });
  let clock = 0;
  const routes = new OpenRouterRoutes(mock.request, () => clock, 1000);
  const providers = await routes.providers(deepseek);
  assert.deepEqual(
    providers.map((provider) => provider.value),
    ['baseten', 'baseten/fast', 'nebius/fp4', 'unavailable/fp8'],
  );
  assert.equal(providers[0]!.throughput, 44);
  assert.equal(providers[2]!.throughput, 88);
  assert.match(
    mock.requested[0]!,
    /^https:\/\/openrouter\.ai\/api\/v1\/models\/deepseek\/deepseek-v4\.1-flash-1017\/endpoints$/,
  );
  assert.match(
    mock.requested[1]!,
    /\/api\/frontend\/v1\/public\/catalog\/catalog\/models\?slug=deepseek%2Fdeepseek-v4\.1-flash-1017$/,
  );
  assert.match(
    mock.requested[2]!,
    /\/api\/frontend\/v1\/public\/stats\/endpoint\?permaslug=deepseek%2Fdeepseek-v4\.1-flash-20261017&variant=standard&perfWorkload=text_generation&latencyMetric=latency$/,
  );
  assert.equal(mock.endpointCalls(), 1);
  await routes.providers(deepseek);
  assert.equal(mock.endpointCalls(), 1);
  assert.equal(mock.requested.length, 3);
  clock = 2000;
  await routes.providers(deepseek);
  assert.equal(mock.endpointCalls(), 2);
  assert.equal(mock.requested.length, 6);
  await assert.rejects(
    routes.providers('openrouter/~deepseek/deepseek-flash-latest'),
    /unavailable/,
  );
});

test('provider fetch refuses failed, malformed, and empty endpoint responses', async () => {
  const failed = new OpenRouterRoutes(
    async () => new Response('nope', { status: 503 }),
    () => 0,
  );
  await assert.rejects(failed.providers(deepseek), /unavailable \(503\)/);
  const malformed = new OpenRouterRoutes(
    async () => new Response('{not json', { status: 200 }),
    () => 0,
  );
  await assert.rejects(malformed.providers(deepseek), /invalid provider list/);
  const empty = new OpenRouterRoutes(
    async () => json({ data: { endpoints: [] } }),
    () => 0,
  );
  await assert.rejects(empty.providers(deepseek), /No upstream providers/);
});

test('routing variants request their own endpoint list and stats variant', async () => {
  const requested: string[] = [];
  const request: typeof fetch = async (input) => {
    const url = String(input);
    requested.push(url);
    if (url.includes('/catalog/catalog/models')) return json({ data: [] });
    if (url.includes('/stats/endpoint')) return json({ data: [] });
    return json({
      data: { endpoints: [{ provider_name: 'Nvidia', tag: 'nvidia/nvfp4', status: 0 }] },
    });
  };
  const routes = new OpenRouterRoutes(request, () => 0, 1000);
  const providers = await routes.providers('openrouter/nvidia/nemotron-3.5-lightning:free');
  assert.equal(providers[0]!.value, 'nvidia/nvfp4');
  assert.match(
    requested[0]!,
    /^https:\/\/openrouter\.ai\/api\/v1\/models\/nvidia\/nemotron-3\.5-lightning:free\/endpoints$/,
  );
  assert.match(
    requested[1]!,
    /catalog\/catalog\/models\?slug=nvidia%2Fnemotron-3\.5-lightning%3Afree$/,
  );
  assert.match(
    requested[2]!,
    /stats\/endpoint\?permaslug=nvidia%2Fnemotron-3\.5-lightning&variant=free&/,
  );
});
