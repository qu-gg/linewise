import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { toolConfiguration } from './tool-configuration.js';
import { EXTENSION_HANDLER_TIMEOUT_MS } from './extension-timeout.js';
import { compactionPolicyConfig, type CompactionPolicy } from './compaction-settings.js';
import { resolveMemoryPolicy, type InheritedMemory, type MemorySettings } from './memory-policy.js';
import {
  memoryBackendError,
  memoryPresentation,
  type MemoryPresentation,
  type MemorySource,
  type MemoryScope,
} from './memory-status.js';

export interface StartupConfiguration {
  config: string;
  memory: MemoryPresentation;
}

interface StartupMemory {
  requested: string;
  effective: string;
  source: MemorySource;
  scope?: MemoryScope;
  autoRecall?: boolean;
  autoRetain?: boolean;
  mnemopi?: Record<string, unknown>;
}

function offlineMnemopi(directory: string, fixture?: string) {
  return {
    noEmbeddings: true,
    llmMode: 'none',
    scoping: 'per-project',
    ...(fixture
      ? {
          dbPath: path.join(directory, 'fixture-memory.sqlite'),
          autoRecall: true,
          autoRetain: true,
        }
      : {}),
  };
}

function mnemopiOverlay(
  directory: string,
  fixture: string | undefined,
  effective: string,
  scope: MemoryScope | undefined,
  autoRecall: boolean | undefined,
  autoRetain: boolean | undefined,
) {
  if (!fixture && effective !== 'mnemopi') return undefined;
  return {
    ...(fixture ? offlineMnemopi(directory, fixture) : {}),
    ...(scope ? { scoping: scope } : {}),
    ...(autoRecall === undefined ? {} : { autoRecall }),
    ...(autoRetain === undefined ? {} : { autoRetain }),
  };
}

function resolveStartupMemory(
  directory: string,
  inherited: InheritedMemory,
  fixture: string | undefined,
  settings: MemorySettings | undefined,
): StartupMemory {
  const requested = String(inherited.backend ?? '');
  const resolved = resolveMemoryPolicy(inherited, settings);
  const unsupported = memoryBackendError(resolved.backend);
  if (unsupported) throw unsupported;
  const fixtureMode = Boolean(fixture);
  const effective = fixtureMode ? 'mnemopi' : resolved.backend;
  const scope = fixtureMode ? 'per-project' : resolved.scope;
  const autoRecall = fixtureMode ? true : resolved.autoRecall;
  const autoRetain = fixtureMode ? true : resolved.autoRetain;
  return {
    requested,
    effective,
    source: fixtureMode ? 'default' : resolved.source,
    scope,
    autoRecall,
    autoRetain,
    mnemopi: mnemopiOverlay(directory, fixture, effective, scope, autoRecall, autoRetain),
  };
}

export async function startupConfig(
  directory: string,
  inherited: InheritedMemory,
  fixture?: string,
  compaction?: CompactionPolicy,
  settings?: MemorySettings,
): Promise<StartupConfiguration> {
  const memory = resolveStartupMemory(directory, inherited, fixture, settings);
  const config = path.join(directory, 'session-config.json');
  await writeFile(
    config,
    JSON.stringify({
      memory: { backend: memory.effective },
      ...(compaction ? compactionPolicyConfig(compaction) : {}),
      ...(memory.mnemopi ? { mnemopi: memory.mnemopi } : {}),
      ...toolConfiguration,
      extensionHandlers: { toolCallTimeoutMs: EXTENSION_HANDLER_TIMEOUT_MS },
    }),
    { mode: 0o600 },
  );
  return {
    config,
    memory: memoryPresentation(memory.requested, {
      effective: memory.effective,
      source: memory.source,
      scope: memory.effective === 'mnemopi' ? memory.scope : undefined,
      autoRecall: memory.effective === 'mnemopi' ? memory.autoRecall : undefined,
      autoRetain: memory.effective === 'mnemopi' ? memory.autoRetain : undefined,
    }),
  };
}
