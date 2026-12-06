export const MEMORY_BACKENDS = ['off', 'local', 'mnemopi'] as const;
export type MemoryBackend = (typeof MEMORY_BACKENDS)[number];
export type MemoryScope = 'global' | 'per-project' | 'per-project-tagged';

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
  available: boolean;
  scope?: MemoryScope;
  autoRecall?: boolean;
  autoRetain?: boolean;
  tools: MemoryTools;
}

export interface EffectiveMemory {
  effective: unknown;
  scope?: MemoryScope;
  autoRecall?: boolean;
  autoRetain?: boolean;
}

const presentationLimit = 32;

function bounded(value: unknown): string {
  return String(value ?? '').slice(0, presentationLimit);
}

export function isMemoryBackend(value: unknown): value is MemoryBackend {
  return MEMORY_BACKENDS.includes(value as MemoryBackend);
}

export function memoryPresentation(
  requested: unknown,
  effective: EffectiveMemory,
): MemoryPresentation {
  const backend = bounded(effective.effective);
  const available = isMemoryBackend(backend);
  return {
    requested: bounded(requested),
    effective: backend,
    available,
    ...(effective.scope ? { scope: effective.scope } : {}),
    ...(effective.autoRecall === undefined ? {} : { autoRecall: effective.autoRecall }),
    ...(effective.autoRetain === undefined ? {} : { autoRetain: effective.autoRetain }),
    // Only tools exposed by startupArguments for this session are claimed.
    tools: {
      retain: available,
      recall: available,
      memoryEdit: available,
      reflect: false,
      learn: false,
    },
  };
}
