/**
 * OMP resolves `memory://` inside the active session: `memory://root[/path]`
 * addresses file-backed artifacts for the local backend, while
 * `memory://<id>` fetches a full Mnemopi row from the calling session's scoped
 * banks. Linewise must not route either form through workspace file consent or
 * a second memory store; it only has to admit the bounded URL.
 */
export interface MemoryReadTarget {
  /** Namespace before the first path separator: `root` or a memory id. */
  namespace: string;
}

const scheme = /^memory:\/\//i;
const rejected: Array<[RegExp, string]> = [
  [/[\0\r\n\t\s]/, 'Memory reads do not accept whitespace or control characters.'],
  [/\\/, 'Memory reads use forward slashes only.'],
  [/[?#]/, 'Memory reads do not accept query strings or fragments.'],
  [/(^|\/)\.\.(?:\/|$)/, 'Memory reads cannot traverse outside the memory namespace.'],
];

export function memoryReadRequest(target: unknown): MemoryReadTarget | undefined {
  if (typeof target !== 'string' || !scheme.test(target)) return;
  if (!target || target.length > 4096)
    throw new Error('Memory reads require a bounded memory:// URL (4096 characters maximum).');
  for (const [pattern, reason] of rejected) if (pattern.test(target)) throw new Error(reason);
  const rest = target.slice('memory://'.length);
  if (!rest || rest.startsWith('/'))
    throw new Error('Memory reads require a namespace: memory://root or memory://<id>.');
  const namespace = rest.split(/[/?#]/, 1)[0]!;
  if (!/^[^@]+$/.test(namespace))
    throw new Error('Memory reads do not accept credentials or an empty namespace.');
  return { namespace };
}
