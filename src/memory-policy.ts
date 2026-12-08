import type { MemoryScope, MemorySource } from './memory-status.js';

export const MEMORY_POLICIES = [
  'inherit',
  'off',
  'project',
  'project-shared',
  'profile-shared',
  'local-files',
] as const;
export type MemoryPolicy = (typeof MEMORY_POLICIES)[number];

export interface MemorySettings {
  policy?: unknown;
  autoRecall?: unknown;
  autoRetain?: unknown;
}

export interface InheritedMemory {
  backend: unknown;
  scope?: MemoryScope;
  autoRecall?: boolean;
  autoRetain?: boolean;
}

export interface ResolvedMemory {
  backend: string;
  source: MemorySource;
  policy: MemoryPolicy;
  scope?: MemoryScope;
  autoRecall?: boolean;
  autoRetain?: boolean;
}

const policyScopes: Record<
  Exclude<MemoryPolicy, 'inherit' | 'off' | 'local-files'>,
  MemoryScope
> = {
  project: 'per-project',
  'project-shared': 'per-project-tagged',
  'profile-shared': 'global',
};

function policyOf(value: unknown): MemoryPolicy {
  return MEMORY_POLICIES.includes(value as MemoryPolicy) ? (value as MemoryPolicy) : 'inherit';
}

function booleanOf(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function autoFlags(settings: MemorySettings, inherited: InheritedMemory) {
  const autoRecall = booleanOf(settings.autoRecall) ?? inherited.autoRecall;
  const autoRetain = booleanOf(settings.autoRetain) ?? inherited.autoRetain;
  return {
    ...(autoRecall === undefined ? {} : { autoRecall }),
    ...(autoRetain === undefined ? {} : { autoRetain }),
  };
}

export function resolveMemoryPolicy(
  inherited: InheritedMemory,
  settings: MemorySettings = {},
): ResolvedMemory {
  const policy = policyOf(settings.policy);
  const backend = String(inherited.backend ?? '').slice(0, 32);
  if (policy === 'inherit')
    return {
      backend,
      source: backend ? 'omp' : 'default',
      policy,
      ...(backend === 'mnemopi' && inherited.scope ? { scope: inherited.scope } : {}),
      ...(backend === 'mnemopi' ? autoFlags(settings, inherited) : {}),
    };
  if (policy === 'off') return { backend: 'off', source: 'workspace', policy };
  if (policy === 'local-files') return { backend: 'local', source: 'workspace', policy };
  return {
    backend: 'mnemopi',
    source: 'workspace',
    policy,
    scope: policyScopes[policy],
    ...autoFlags(settings, inherited),
  };
}
