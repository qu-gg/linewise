import type { InheritedMemory } from './memory-policy.js';
import type { MemoryScope } from './memory-status.js';

type Run = (
  command: string,
  args: string[],
  options: { cwd: string; timeout: number; maxBuffer: number },
) => Promise<{ stdout: string }>;

export async function readOmpMemory(
  run: Run,
  executable: string,
  cwd: string,
): Promise<InheritedMemory> {
  const read = async (key: string) => {
    const output = await run(executable, ['config', 'get', key, '--json'], {
      cwd,
      timeout: 15_000,
      maxBuffer: 65536,
    });
    return (JSON.parse(output.stdout) as { value?: unknown }).value;
  };
  const backend = await read('memory.backend');
  const [scopeValue, autoRecallValue, autoRetainValue] = await Promise.all(
    ['mnemopi.scoping', 'mnemopi.autoRecall', 'mnemopi.autoRetain'].map((key) =>
      read(key).catch(() => undefined),
    ),
  );
  const scope: MemoryScope | undefined =
    scopeValue === 'global' || scopeValue === 'per-project' || scopeValue === 'per-project-tagged'
      ? scopeValue
      : undefined;
  return {
    backend,
    scope,
    autoRecall: typeof autoRecallValue === 'boolean' ? autoRecallValue : undefined,
    autoRetain: typeof autoRetainValue === 'boolean' ? autoRetainValue : undefined,
  };
}
