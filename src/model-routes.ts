import { z } from 'zod';

export interface RouteOption {
  value: string;
  name: string;
  /** Display-only summary; the endpoint slug stays in `value`. */
  label?: string;
  description?: string;
  disabled?: boolean;
  /** 30-minute p50 output tokens per second, when OpenRouter reports it. */
  throughput?: number;
  /** USD per completion token, when OpenRouter reports it. */
  completionPrice?: number;
  /** Representative endpoint quantization, when OpenRouter reports it. */
  quantization?: string;
}

/** Best eligible endpoint under the throughput-per-completion-dollar score. */
export interface OptimalRoute {
  provider: string;
  name: string;
  score: number;
  throughput: number;
  completionPrice: number;
}

export interface OpenRouterRouteModel {
  /** Canonical `author/model` id without the OpenRouter prefix or routing variant. */
  model: string;
  /** OpenRouter routing variant suffix such as `free` or `batch`. */
  variant?: string;
}

const providerResponse = z.object({
  data: z.object({
    endpoints: z.array(z.unknown()).max(256),
  }),
});
const providerEndpoint = z.object({
  provider_name: z.string().optional(),
  tag: z.string().max(300),
  status: z.number().optional(),
  throughput_last_30m: z.unknown().optional(),
  pricing: z.unknown().optional(),
  quantization: z.unknown().optional(),
});
const endpointStatsResponse = z.object({
  data: z
    .array(
      z.object({
        provider_slug: z.string().max(300),
        stats: z.unknown().optional(),
      }),
    )
    .max(512),
});
const modelCatalogResponse = z.object({
  data: z
    .array(
      z.object({
        slug: z.string().max(300).optional(),
        permaslug: z.string().max(300),
        endpoint: z
          .object({
            model_variant_slug: z.string().max(300).optional(),
            variant: z.string().max(64).optional(),
          })
          .nullish(),
      }),
    )
    .max(64),
});

const OPENROUTER_PREFIX = 'openrouter/';
const OPENROUTER_ENDPOINT = 'https://openrouter.ai/api/v1/models';
const OPENROUTER_CATALOG = 'https://openrouter.ai/api/frontend/v1/public/catalog/catalog/models';
const OPENROUTER_ENDPOINT_STATS = 'https://openrouter.ai/api/frontend/v1/public/stats/endpoint';
const ROUTING_VARIANT = /:(free|batch|nitro|floor|online|exacto)$/;
const MODEL_PART = /^[A-Za-z0-9._-]+$/;
const SLUG_SEGMENT = '[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?';
/** Exact OpenRouter endpoint slug shape accepted by OMP's `model@endpoint` parser. */
export const OPENROUTER_ENDPOINT_SLUG = new RegExp(`^${SLUG_SEGMENT}(?:/${SLUG_SEGMENT}){0,3}$`);
const CACHE_TTL_MS = 10 * 60_000;
const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_CATALOG_BYTES = 256 * 1024;
const MAX_STATS_BYTES = 2 * 1024 * 1024;

/** The canonical OpenRouter model and routing variant behind an OMP `openrouter/...` selector. */
export function openRouterRoute(selector: string): OpenRouterRouteModel | undefined {
  if (!selector.startsWith(OPENROUTER_PREFIX)) return undefined;
  let model = selector.slice(OPENROUTER_PREFIX.length);
  if (!model || model.startsWith('~') || model.includes('@')) return undefined;
  const variant = model.match(ROUTING_VARIANT)?.[1];
  if (variant) model = model.slice(0, -(variant.length + 1));
  const parts = model.split('/');
  if (parts.length !== 2 || !parts.every((part) => MODEL_PART.test(part))) return undefined;
  return variant ? { model, variant } : { model };
}

/** The canonical OpenRouter model behind an OMP `openrouter/...` selector. */
export function openRouterModel(selector: string): string | undefined {
  return openRouterRoute(selector)?.model;
}

/** A routed model selector that OMP's startup resolver accepts for new sessions. */
export function routeSelector(model: string, provider: string): string {
  if (!openRouterModel(model)) throw new Error('Provider routing is unavailable for this model.');
  if (!OPENROUTER_ENDPOINT_SLUG.test(provider)) throw new Error('Invalid OpenRouter provider.');
  return `${model}@${provider}`;
}

export function routeBaseModel(selector: string): string {
  const at = selector.indexOf('@');
  return at > 0 ? selector.slice(0, at) : selector;
}

export function routeProvider(selector: string): string | undefined {
  const at = selector.indexOf('@');
  return at > 0 ? selector.slice(at + 1) : undefined;
}

interface EndpointProvider {
  tag: string;
  name: string;
  available: boolean;
  throughput?: number;
  completionPrice?: number;
  quantization?: string;
}

function providerName(raw: string | undefined, slug: string): string {
  return (
    (raw ?? slug)
      .replace(/[\p{Cc}\p{Cf}]/gu, '')
      .trim()
      .slice(0, 100) || slug
  );
}

function positiveMetric(raw: unknown): number | undefined {
  let value = raw;
  if (typeof value === 'string') {
    if (!/^(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value.trim())) return undefined;
    value = Number(value);
  }
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function endpointQuantization(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const value = raw
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .trim()
    .slice(0, 32);
  return value && value.toLocaleLowerCase() !== 'unknown' ? value : undefined;
}

/** Stable provider/route summary: name, 30m throughput, output price, quantization. */
export function routeMetricsSummary(
  name: string,
  throughput?: number,
  completionPrice?: number,
  quantization?: string,
): string {
  const parts = [name];
  const speed = positiveMetric(throughput);
  if (speed !== undefined) parts.push(`${speed.toFixed(1)} tok/s`);
  const price = positiveMetric(completionPrice);
  if (price !== undefined) parts.push(`$${(price * 1_000_000).toFixed(2)}/M output`);
  const quant = endpointQuantization(quantization);
  if (quant && !name.toLocaleLowerCase().includes(quant.toLocaleLowerCase())) parts.push(quant);
  return parts.join(' · ');
}

function endpointThroughput(raw: unknown): number | undefined {
  if (raw && typeof raw === 'object' && 'p50' in raw)
    return positiveMetric((raw as { p50?: unknown }).p50);
  return positiveMetric(raw);
}

function endpointStatsThroughput(raw: unknown): number | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  return positiveMetric((raw as { p50_throughput?: unknown }).p50_throughput);
}

function endpointCompletionPrice(raw: unknown): number | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  return positiveMetric((raw as { completion?: unknown }).completion);
}
function endpointProvider(raw: unknown): EndpointProvider | undefined {
  const endpoint = providerEndpoint.safeParse(raw);
  if (!endpoint.success) return undefined;
  const {
    tag,
    provider_name: name,
    status,
    throughput_last_30m,
    pricing,
    quantization,
  } = endpoint.data;
  if (!OPENROUTER_ENDPOINT_SLUG.test(tag)) return undefined;
  const slug = tag.split('/')[0]!;
  const throughput = endpointThroughput(throughput_last_30m);
  const completionPrice = endpointCompletionPrice(pricing);
  const reportedQuantization = endpointQuantization(quantization);
  return {
    tag,
    name: providerName(name, slug),
    available: status === undefined || status >= 0,
    ...(throughput !== undefined ? { throughput } : {}),
    ...(completionPrice !== undefined ? { completionPrice } : {}),
    ...(reportedQuantization !== undefined ? { quantization: reportedQuantization } : {}),
  };
}

function metricDetail(value: number | undefined, format: (metric: number) => string): string {
  const metric = positiveMetric(value);
  return metric === undefined ? 'not reported' : format(metric);
}

/** Unique display name: provider plus endpoint variant/region/tier suffix when present. */
function endpointName(provider: string, tag: string): string {
  const slash = tag.indexOf('/');
  if (slash === -1) return provider;
  const suffix = `(${tag.slice(slash + 1)})`;
  return provider.toLocaleLowerCase().includes(suffix.toLocaleLowerCase())
    ? provider
    : `${provider} ${suffix}`;
}

function endpointDescription(
  endpoint: EndpointProvider,
  throughput: number | undefined,
  completionPrice: number | undefined,
): string {
  return [
    `30m p50 output throughput: ${metricDetail(throughput, (metric) => `${metric.toFixed(1)} tok/s`)}`,
    `completion price: ${metricDetail(completionPrice, (metric) => `$${(metric * 1_000_000).toFixed(2)}/M output`)}`,
    `quantization: ${endpoint.quantization ?? 'not reported'}`,
    `endpoint: ${endpoint.tag}`,
    ...(endpoint.available ? [] : ['unavailable']),
  ]
    .join(' · ')
    .slice(0, 300);
}

function endpointOption(endpoint: EndpointProvider): RouteOption {
  const name = endpointName(endpoint.name, endpoint.tag);
  const throughput = endpoint.available ? endpoint.throughput : undefined;
  const completionPrice = endpoint.available ? endpoint.completionPrice : undefined;
  return {
    value: endpoint.tag,
    name,
    label: routeMetricsSummary(name, throughput, completionPrice, endpoint.quantization).slice(
      0,
      200,
    ),
    description: endpointDescription(endpoint, throughput, completionPrice),
    ...(endpoint.available ? {} : { disabled: true }),
    ...(throughput !== undefined ? { throughput } : {}),
    ...(completionPrice !== undefined ? { completionPrice } : {}),
    ...(endpoint.quantization !== undefined ? { quantization: endpoint.quantization } : {}),
  };
}

/** One selectable option per OpenRouter endpoint, preserving variant identity and metrics. */
export function parseOpenRouterProviders(
  body: unknown,
  throughputByTag?: ReadonlyMap<string, number>,
): RouteOption[] {
  const parsed = providerResponse.safeParse(body);
  if (!parsed.success) throw new Error('Invalid OpenRouter provider list.');
  const endpoints = new Map<string, EndpointProvider>();
  for (const raw of parsed.data.data.endpoints) {
    const endpoint = endpointProvider(raw);
    if (!endpoint) continue;
    const throughput = throughputByTag?.get(endpoint.tag);
    if (throughput !== undefined) endpoint.throughput = throughput;
    endpoints.set(endpoint.tag, endpoint);
  }
  return [...endpoints.values()]
    .map(endpointOption)
    .sort(
      (left, right) =>
        left.name.localeCompare(right.name, undefined, { sensitivity: 'base' }) ||
        left.value.localeCompare(right.value),
    );
}

/** Extract 30-minute p50 throughput per OpenRouter endpoint slug from public stats. */
export function parseOpenRouterEndpointStats(body: unknown): Map<string, number> {
  const parsed = endpointStatsResponse.safeParse(body);
  if (!parsed.success) throw new Error('Invalid OpenRouter endpoint stats.');
  const throughput = new Map<string, number>();
  for (const row of parsed.data.data) {
    if (!OPENROUTER_ENDPOINT_SLUG.test(row.provider_slug)) continue;
    const value = endpointStatsThroughput(row.stats);
    if (value !== undefined) throughput.set(row.provider_slug, value);
  }
  return throughput;
}

function resolvePermaslug(body: unknown, route: OpenRouterRouteModel): string | undefined {
  const parsed = modelCatalogResponse.safeParse(body);
  if (!parsed.success) return undefined;
  const entries = parsed.data.data;
  const variantSlug = route.variant ? `${route.model}:${route.variant}` : route.model;
  const exact = entries.find((entry) => entry.endpoint?.model_variant_slug === variantSlug);
  if (exact) return exact.permaslug;
  const base = entries.find((entry) => entry.slug === route.model);
  if (base) return base.permaslug;
  const standard = entries.find(
    (entry) => entry.endpoint?.variant === 'standard' && entry.slug === route.model,
  );
  return standard?.permaslug ?? entries[0]?.permaslug;
}

function statsVariant(variant: string | undefined): string {
  return variant === 'free' || variant === 'batch' ? variant : 'standard';
}

function betterOptimal(candidate: OptimalRoute, current: OptimalRoute): boolean {
  if (candidate.score !== current.score) return candidate.score > current.score;
  if (candidate.completionPrice !== current.completionPrice)
    return candidate.completionPrice < current.completionPrice;
  const name = candidate.name.localeCompare(current.name, undefined, { sensitivity: 'base' });
  if (name !== 0) return name < 0;
  return candidate.provider < current.provider;
}

/** Choose the eligible endpoint with the highest throughput per completion dollar. */
export function optimalRoute(options: readonly RouteOption[]): OptimalRoute | undefined {
  let best: OptimalRoute | undefined;
  for (const option of options) {
    if (option.disabled) continue;
    const throughput = positiveMetric(option.throughput);
    const completionPrice = positiveMetric(option.completionPrice);
    if (throughput === undefined || completionPrice === undefined) continue;
    const score = throughput / completionPrice;
    if (!Number.isFinite(score)) continue;
    const candidate = {
      provider: option.value,
      name: option.name,
      score,
      throughput,
      completionPrice,
    };
    if (!best || betterOptimal(candidate, best)) best = candidate;
  }
  return best;
}

function openRouterRequest(): RequestInit {
  return {
    method: 'GET',
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  };
}

export class OpenRouterRoutes {
  private readonly cache = new Map<string, { expiresAt: number; providers: RouteOption[] }>();

  constructor(
    private readonly request: typeof fetch = globalThis.fetch,
    private readonly now: () => number = Date.now,
    private readonly ttlMs = CACHE_TTL_MS,
  ) {}

  async providers(selector: string): Promise<RouteOption[]> {
    const route = openRouterRoute(selector);
    if (!route) throw new Error('Provider routing is unavailable for this model.');
    const cacheKey = route.variant ? `${route.model}:${route.variant}` : route.model;
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAt > this.now()) return cached.providers;
    const [body, throughputByTag] = await Promise.all([
      this.endpoints(route),
      this.endpointStats(route),
    ]);
    const providers = parseOpenRouterProviders(body, throughputByTag);
    if (!providers.length) throw new Error('No upstream providers are listed for this model.');
    this.cache.set(cacheKey, { expiresAt: this.now() + this.ttlMs, providers });
    return providers;
  }

  private async endpoints(route: OpenRouterRouteModel): Promise<unknown> {
    const [author, slug] = route.model.split('/');
    if (!author || !slug) throw new Error('Provider routing is unavailable for this model.');
    const variant = route.variant ? `:${route.variant}` : '';
    const response = await this.request(
      `${OPENROUTER_ENDPOINT}/${encodeURIComponent(author)}/${encodeURIComponent(slug)}${variant}/endpoints`,
      openRouterRequest(),
    );
    if (!response.ok)
      throw new Error(`OpenRouter provider list is unavailable (${response.status}).`);
    const text = await response.text();
    if (text.length > MAX_RESPONSE_BYTES) throw new Error('OpenRouter provider list is too large.');
    try {
      return JSON.parse(text);
    } catch {
      throw new Error('OpenRouter returned an invalid provider list.');
    }
  }

  private async json(url: string, maxBytes: number): Promise<unknown> {
    const response = await this.request(url, openRouterRequest());
    if (!response.ok) throw new Error(`OpenRouter metadata is unavailable (${response.status}).`);
    const text = await response.text();
    if (text.length > maxBytes) throw new Error('OpenRouter metadata is too large.');
    try {
      return JSON.parse(text);
    } catch {
      throw new Error('OpenRouter returned invalid metadata.');
    }
  }

  private async endpointStats(route: OpenRouterRouteModel): Promise<Map<string, number>> {
    try {
      const variantSlug = route.variant ? `${route.model}:${route.variant}` : route.model;
      let permaslug = route.model;
      try {
        const catalog = await this.json(
          `${OPENROUTER_CATALOG}?slug=${encodeURIComponent(variantSlug)}`,
          MAX_CATALOG_BYTES,
        );
        permaslug = resolvePermaslug(catalog, route) ?? permaslug;
      } catch {
        // Catalog resolution is best-effort; stats can still match the model slug directly.
      }
      const params = new URLSearchParams({
        permaslug,
        variant: statsVariant(route.variant),
        perfWorkload: 'text_generation',
        latencyMetric: 'latency',
      });
      const body = await this.json(`${OPENROUTER_ENDPOINT_STATS}?${params}`, MAX_STATS_BYTES);
      return parseOpenRouterEndpointStats(body);
    } catch {
      return new Map();
    }
  }
}
