import test from 'node:test';
import assert from 'node:assert/strict';
import {
  openRouterModel,
  openRouterRoute,
  optimalRoute,
  parseOpenRouterEndpointStats,
  parseOpenRouterProviders,
  routeBaseModel,
  routeProvider,
  routeSelector,
} from '../model-routes.js';

const endpoints = {
  data: {
    endpoints: [
      {
        provider_name: 'BaseTen',
        tag: 'baseten/fast',
        status: 0,
      },
      {
        provider_name: 'BaseTen',
        tag: 'baseten',
        status: 0,
      },
      {
        provider_name: 'Nebius',
        tag: 'nebius/fp4',
        status: 0,
      },
      {
        provider_name: 'Unavailable',
        tag: 'unavailable/fp8',
        status: -5,
      },
      {
        provider_name: '<script>',
        tag: 'not a slug',
      },
    ],
  },
};

const rankedEndpoints = {
  data: {
    endpoints: [
      {
        provider_name: 'BaseTen',
        tag: 'baseten/slow',
        status: 0,
        throughput_last_30m: { p50: 20 },
        pricing: { completion: '0.000001' },
        quantization: 'fp8',
      },
      {
        provider_name: 'BaseTen',
        tag: 'baseten/fast',
        status: 0,
        throughput_last_30m: { p50: 60 },
        pricing: { completion: '0.000002' },
        quantization: 'fp4',
      },
      {
        provider_name: 'Scalar',
        tag: 'scalar/fp8',
        status: 0,
        throughput_last_30m: 30,
        pricing: { completion: '0.000001' },
        quantization: 'fp8',
      },
      {
        provider_name: 'Zeta',
        tag: 'zeta/fp8',
        status: 0,
        throughput_last_30m: { p50: 30 },
        pricing: { completion: '0.000001' },
        quantization: 'fp8',
      },
      {
        provider_name: 'Offline',
        tag: 'offline/fp8',
        status: -5,
        throughput_last_30m: { p50: 999 },
        pricing: { completion: '0.0000001' },
        quantization: 'fp8',
      },
      {
        provider_name: 'NoPrice',
        tag: 'noprice/fp8',
        status: 0,
        throughput_last_30m: { p50: 5 },
        pricing: { completion: null },
        quantization: 'fp8',
      },
      {
        provider_name: 'Zero',
        tag: 'zero/fp8',
        status: 0,
        throughput_last_30m: { p50: 0 },
        pricing: { completion: '0.000001' },
        quantization: 'fp8',
      },
    ],
  },
};

test('OpenRouter selectors map to canonical endpoint model ids and variants', () => {
  assert.equal(
    openRouterModel('openrouter/deepseek/deepseek-v4.1-flash-1017'),
    'deepseek/deepseek-v4.1-flash-1017',
  );
  assert.equal(
    openRouterModel('openrouter/deepseek/deepseek-v4.1-flash-1017:batch'),
    'deepseek/deepseek-v4.1-flash-1017',
  );
  assert.deepEqual(openRouterRoute('openrouter/deepseek/deepseek-v4.1-flash-1017:batch'), {
    model: 'deepseek/deepseek-v4.1-flash-1017',
    variant: 'batch',
  });
  assert.deepEqual(openRouterRoute('openrouter/deepseek/deepseek-v4.1-flash-1017'), {
    model: 'deepseek/deepseek-v4.1-flash-1017',
  });
  assert.equal(openRouterModel('openrouter/~deepseek/deepseek-flash-latest'), undefined);
  assert.equal(openRouterModel('openrouter/deepseek'), undefined);
  assert.equal(openRouterModel('openrouter/deepseek/model@baseten'), undefined);
  assert.equal(openRouterModel('anthropic/claude'), undefined);
  assert.equal(openRouterModel('openrouter/deepseek/model/extra'), undefined);
});

test('routed selectors preserve the exact model and endpoint identity', () => {
  const selector = routeSelector('openrouter/deepseek/deepseek-v4.1-flash-1017', 'baseten');
  assert.equal(selector, 'openrouter/deepseek/deepseek-v4.1-flash-1017@baseten');
  assert.equal(routeBaseModel(selector), 'openrouter/deepseek/deepseek-v4.1-flash-1017');
  assert.equal(routeProvider(selector), 'baseten');
  const variant = routeSelector('openrouter/deepseek/deepseek-v4.1-flash-1017', 'baseten/fast');
  assert.equal(variant, 'openrouter/deepseek/deepseek-v4.1-flash-1017@baseten/fast');
  assert.equal(routeBaseModel(variant), 'openrouter/deepseek/deepseek-v4.1-flash-1017');
  assert.equal(routeProvider(variant), 'baseten/fast');
  assert.throws(() => routeSelector('anthropic/claude', 'baseten'), /unavailable/);
  assert.throws(
    () => routeSelector('openrouter/deepseek/deepseek-v4.1-flash-1017', 'Not A Slug'),
    /Invalid/,
  );
});

test('provider parsing lists every endpoint variant and marks unavailable endpoints', () => {
  assert.deepEqual(parseOpenRouterProviders(endpoints), [
    {
      value: 'baseten',
      name: 'BaseTen',
      label: 'BaseTen',
      description:
        '30m p50 output throughput: not reported · completion price: not reported · quantization: not reported · endpoint: baseten',
    },
    {
      value: 'baseten/fast',
      name: 'BaseTen (fast)',
      label: 'BaseTen (fast)',
      description:
        '30m p50 output throughput: not reported · completion price: not reported · quantization: not reported · endpoint: baseten/fast',
    },
    {
      value: 'nebius/fp4',
      name: 'Nebius (fp4)',
      label: 'Nebius (fp4)',
      description:
        '30m p50 output throughput: not reported · completion price: not reported · quantization: not reported · endpoint: nebius/fp4',
    },
    {
      value: 'unavailable/fp8',
      name: 'Unavailable (fp8)',
      label: 'Unavailable (fp8)',
      description:
        '30m p50 output throughput: not reported · completion price: not reported · quantization: not reported · endpoint: unavailable/fp8 · unavailable',
      disabled: true,
    },
  ]);
  assert.deepEqual(parseOpenRouterProviders({ data: { endpoints: [] } }), []);
  assert.throws(() => parseOpenRouterProviders({}), /Invalid/);
  assert.throws(() => parseOpenRouterProviders([]), /Invalid/);
});

test('provider parsing keeps each endpoint variant metrics, quantization and identity', () => {
  const parsed = parseOpenRouterProviders(rankedEndpoints);
  const slow = parsed.find((option) => option.value === 'baseten/slow');
  assert.ok(slow);
  assert.equal(slow.throughput, 20);
  assert.equal(slow.completionPrice, 0.000001);
  assert.equal(slow.label, 'BaseTen (slow) · 20.0 tok/s · $1.00/M output · fp8');
  assert.match(slow.description ?? '', /30m p50 output throughput: 20\.0 tok\/s/);
  assert.match(slow.description ?? '', /completion price: \$1\.00\/M output/);
  assert.match(slow.description ?? '', /endpoint: baseten\/slow/);

  const fast = parsed.find((option) => option.value === 'baseten/fast');
  assert.ok(fast);
  assert.equal(fast.throughput, 60);
  assert.equal(fast.completionPrice, 0.000002);
  assert.equal(fast.label, 'BaseTen (fast) · 60.0 tok/s · $2.00/M output · fp4');
  assert.match(fast.description ?? '', /quantization: fp4/);
  assert.match(fast.description ?? '', /endpoint: baseten\/fast/);

  const optimal = optimalRoute(parsed);
  assert.ok(optimal);
  assert.equal(optimal.provider, 'scalar/fp8');
  assert.equal(optimal.name, 'Scalar (fp8)');
  assert.equal(optimal.throughput, 30);
  assert.equal(optimal.completionPrice, 0.000001);
  assert.ok(Math.abs(optimal.score - 30_000_000) < 1);
});

test('provider labels omit missing metrics while titles explain them', () => {
  const parsed = parseOpenRouterProviders(rankedEndpoints);
  const noprice = parsed.find((option) => option.value === 'noprice/fp8');
  assert.ok(noprice);
  assert.equal(noprice.label, 'NoPrice (fp8) · 5.0 tok/s');
  assert.match(noprice.description ?? '', /completion price: not reported/);
  assert.equal(noprice.completionPrice, undefined);

  const zero = parsed.find((option) => option.value === 'zero/fp8');
  assert.ok(zero);
  assert.equal(zero.label, 'Zero (fp8) · $1.00/M output');
  assert.equal(zero.throughput, undefined);

  const offline = parsed.find((option) => option.value === 'offline/fp8');
  assert.ok(offline);
  assert.equal(offline.label, 'Offline (fp8)');
  assert.equal(offline.throughput, undefined);
  assert.equal(offline.disabled, true);
  assert.match(offline.description ?? '', /unavailable/);
});

test('provider labels surface throughput, output price, and bounded quantization', () => {
  const [provider] = parseOpenRouterProviders({
    data: {
      endpoints: [
        {
          provider_name: 'DeepInfra',
          tag: 'deepinfra/fp8',
          status: 0,
          throughput_last_30m: { p50: 42 },
          pricing: { completion: '0.00000044' },
          quantization: '\u0000  fp8  ',
        },
      ],
    },
  });
  assert.ok(provider);
  assert.equal(provider.label, 'DeepInfra (fp8) · 42.0 tok/s · $0.44/M output');
  assert.match(provider.description ?? '', /30m p50 output throughput: 42\.0 tok\/s/);
  assert.match(provider.description ?? '', /completion price: \$0\.44\/M output/);
  assert.match(provider.description ?? '', /quantization: fp8/);
  assert.match(provider.description ?? '', /endpoint: deepinfra\/fp8/);

  const [withoutPrice] = parseOpenRouterProviders({
    data: {
      endpoints: [
        {
          provider_name: 'Metered',
          tag: 'metered/bf16',
          status: 0,
          throughput_last_30m: { p50: 12 },
          quantization: 'bf16',
        },
      ],
    },
  });
  assert.ok(withoutPrice);
  assert.equal(withoutPrice.label, 'Metered (bf16) · 12.0 tok/s');
  assert.match(withoutPrice.description ?? '', /completion price: not reported/);

  const [bounded] = parseOpenRouterProviders({
    data: {
      endpoints: [
        {
          provider_name: 'Bounded',
          tag: 'bounded/fp8',
          status: 0,
          quantization: 'q'.repeat(40),
        },
      ],
    },
  });
  assert.ok(bounded);
  assert.equal(bounded.quantization, 'q'.repeat(32));
  assert.equal(bounded.label, `Bounded (fp8) · ${'q'.repeat(32)}`);

  const [unknownQuant] = parseOpenRouterProviders({
    data: {
      endpoints: [
        {
          provider_name: 'Unnamed',
          tag: 'unnamed',
          status: 0,
          quantization: 'unknown',
        },
      ],
    },
  });
  assert.ok(unknownQuant);
  assert.equal(unknownQuant.quantization, undefined);
  assert.equal(unknownQuant.label, 'Unnamed');
});

test('public endpoint stats supply 30m p50 throughput per endpoint slug', () => {
  const stats = parseOpenRouterEndpointStats({
    data: [
      {
        provider_slug: 'baseten/fast',
        stats: { p50_throughput: 75, throughput_request_count: 10 },
      },
      { provider_slug: 'baseten', stats: { p50_throughput: '25' } },
      { provider_slug: 'not a slug', stats: { p50_throughput: 99 } },
      { provider_slug: 'zero', stats: { p50_throughput: 0 } },
      { provider_slug: 'missing', stats: null },
    ],
  });
  assert.equal(stats.get('baseten/fast'), 75);
  assert.equal(stats.get('baseten'), 25);
  assert.equal(stats.has('not a slug'), false);
  assert.equal(stats.has('zero'), false);
  assert.equal(stats.has('missing'), false);
  assert.throws(() => parseOpenRouterEndpointStats({}), /Invalid/);

  const parsed = parseOpenRouterProviders(
    {
      data: {
        endpoints: [
          {
            provider_name: 'BaseTen',
            tag: 'baseten',
            status: 0,
            throughput_last_30m: null,
            pricing: { completion: '0.000002' },
          },
          {
            provider_name: 'BaseTen',
            tag: 'baseten/fast',
            status: 0,
            throughput_last_30m: null,
            pricing: { completion: '0.000004' },
          },
        ],
      },
    },
    stats,
  );
  const slow = parsed.find((option) => option.value === 'baseten');
  const fast = parsed.find((option) => option.value === 'baseten/fast');
  assert.ok(slow && fast);
  assert.equal(slow.label, 'BaseTen · 25.0 tok/s · $2.00/M output');
  assert.equal(fast.label, 'BaseTen (fast) · 75.0 tok/s · $4.00/M output');
  assert.equal(optimalRoute(parsed)?.provider, 'baseten/fast');
});

test('Optimal ranking excludes missing metrics and breaks ties deterministically', () => {
  assert.equal(optimalRoute([]), undefined);
  assert.equal(optimalRoute([{ value: 'missing', name: 'Missing' }]), undefined);
  assert.equal(
    optimalRoute([{ value: 'zero', name: 'Zero', throughput: 0, completionPrice: 1 }]),
    undefined,
  );
  assert.equal(
    optimalRoute([{ value: 'bad', name: 'Bad', throughput: 1, completionPrice: Number.NaN }]),
    undefined,
  );
  assert.equal(
    optimalRoute([
      { value: 'zeta', name: 'Zeta', throughput: 10, completionPrice: 0.000001 },
      { value: 'beta', name: 'Beta', throughput: 10, completionPrice: 0.000002 },
      { value: 'alpha', name: 'Alpha', throughput: 10, completionPrice: 0.000001 },
      { value: 'alpha-2', name: 'Alpha', throughput: 10, completionPrice: 0.000001 },
    ])?.provider,
    'alpha',
  );
});
