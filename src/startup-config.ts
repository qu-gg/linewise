import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { toolConfiguration } from './host-tools.js';
import { EXTENSION_HANDLER_TIMEOUT_MS } from './extension-timeout.js';
import { compactionPolicyConfig, type CompactionPolicy } from './compaction-settings.js';
import { isMemoryBackend, memoryPresentation, type MemoryPresentation } from './memory-status.js';

export interface StartupConfiguration {
  config: string;
  memory: MemoryPresentation;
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

export async function startupConfig(
  directory: string,
  backend: unknown,
  fixture?: string,
  compaction?: CompactionPolicy,
): Promise<StartupConfiguration> {
  const requested = String(backend);
  if (!isMemoryBackend(requested))
    throw new Error('This build supports local or Mnemopi memory, not remote memory services.');
  const offline = Boolean(fixture) || requested === 'off';
  const effective = offline ? 'mnemopi' : requested;
  const config = path.join(directory, 'session-config.json');
  await writeFile(
    config,
    JSON.stringify({
      memory: { backend: effective },
      ...(compaction ? compactionPolicyConfig(compaction) : {}),
      ...(offline ? { mnemopi: offlineMnemopi(directory, fixture) } : {}),
      ...toolConfiguration,
      extensionHandlers: { toolCallTimeoutMs: EXTENSION_HANDLER_TIMEOUT_MS },
    }),
    { mode: 0o600 },
  );
  return {
    config,
    memory: memoryPresentation(requested, {
      effective,
      scope: offline ? 'per-project' : undefined,
      autoRecall: fixture ? true : undefined,
      autoRetain: fixture ? true : undefined,
    }),
  };
}
