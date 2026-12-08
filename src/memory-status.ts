export const MEMORY_BACKENDS = ['off', 'local', 'mnemopi'] as const;
export type MemoryBackend = (typeof MEMORY_BACKENDS)[number];
export type MemoryScope = 'global' | 'per-project' | 'per-project-tagged';
export type MemorySource = 'omp' | 'workspace' | 'default';

export interface MemoryTools {
  retain: boolean;
  recall: boolean;
  memoryEdit: boolean;
  reflect: boolean;
  learn: boolean;
}

export interface MemoryPresentation {
  requested: string;
  effective: string;
  source: MemorySource;
  available: boolean;
  scope?: MemoryScope;
  autoRecall?: boolean;
  autoRetain?: boolean;
  tools: MemoryTools;
}

export interface EffectiveMemory {
  effective: unknown;
  source?: MemorySource;
  scope?: MemoryScope;
  autoRecall?: boolean;
  autoRetain?: boolean;
}

const presentationLimit = 32;
const unavailableTools: MemoryTools = {
  retain: false,
  recall: false,
  memoryEdit: false,
  reflect: false,
  learn: false,
};

function bounded(value: unknown): string {
  return String(value ?? '').slice(0, presentationLimit);
}

export function isMemoryBackend(value: unknown): value is MemoryBackend {
  return MEMORY_BACKENDS.includes(value as MemoryBackend);
}

export function memoryBackendError(value: unknown): Error | undefined {
  if (isMemoryBackend(value)) return undefined;
  const backend = bounded(value);
  if (backend === 'hindsight')
    return new Error(
      'This build does not support Hindsight memory. Configure local or Mnemopi memory instead.',
    );
  if (backend === 'sharpshooter')
    return new Error(
      'This build does not support Sharpshooter memory. Configure local or Mnemopi memory instead.',
    );
  return new Error(
    `Unsupported memory backend "${backend}". This build supports off, local or Mnemopi memory.`,
  );
}

export function memoryPresentation(
  requested: unknown,
  effective: EffectiveMemory,
): MemoryPresentation {
  const backend = bounded(effective.effective);
  const available = backend === 'local' || backend === 'mnemopi';
  return {
    requested: bounded(requested),
    effective: backend,
    source: effective.source ?? 'default',
    available,
    ...(effective.scope ? { scope: effective.scope } : {}),
    ...(effective.autoRecall === undefined ? {} : { autoRecall: effective.autoRecall }),
    ...(effective.autoRetain === undefined ? {} : { autoRetain: effective.autoRetain }),
    // Only tools exposed by startupArguments for this session are claimed.
    tools: available
      ? { retain: true, recall: true, memoryEdit: true, reflect: false, learn: false }
      : unavailableTools,
  };
}
