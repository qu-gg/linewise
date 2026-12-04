import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { assertNotControlPath } from './control-paths.js';
import { PathGuard } from './review.js';

export function hasShebang(content: string): boolean {
  return content.startsWith('#!') && !content.startsWith('#![');
}

export function introducesShebang(before: string | null | undefined, after: string): boolean {
  return hasShebang(after) && (before == null || !hasShebang(before));
}

export const SHEBANG_ERROR = 'Executable-bit side effects are disabled.';

const textExtensions = new Set([
  '.txt',
  '.md',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
  '.yml',
  '.yaml',
  '.toml',
  '.css',
  '.scss',
  '.html',
  '.xml',
  '.csv',
  '.py',
  '.rs',
  '.go',
  '.java',
  '.c',
  '.h',
  '.cpp',
  '.sh',
  '.sql',
  '.ini',
  '.cfg',
  '.conf',
  '.log',
  '.gitignore',
]);

export function pathReason(target: unknown, textOnly = true): string | undefined {
  if (
    typeof target !== 'string' ||
    !target ||
    /[:\0[\]#?~]/.test(target) ||
    target.split(/[\\/]/).includes('..')
  )
    return 'Use a plain file path without schemes, selectors, wrappers, or traversal.';
  if (/\.(zip|tar|tgz|gz|bz2|xz|7z|sqlite3?|db)(?:$|[/\\])/i.test(target))
    return 'Archive and database targets are disabled because they bypass ACP text-file review.';
  if (
    textOnly &&
    !textExtensions.has(path.extname(target).toLowerCase()) &&
    !['AGENTS.md', '.gitignore', 'Dockerfile', 'Makefile'].includes(path.basename(target))
  )
    return 'This feasibility build supports explicitly recognized text-file types only.';
}

export async function checkedPath(
  target: string,
  cwd: string,
  artifacts = process.env.VS_OMP_ARTIFACTS_ROOT,
  textOnly = true,
): Promise<string> {
  const reason = pathReason(target, textOnly);
  if (reason) throw new Error(reason);
  return resolvePath(target, cwd, artifacts);
}

async function resolvePath(
  target: string,
  cwd: string,
  artifacts?: string,
  mutation = true,
): Promise<string> {
  const resolved = (await new PathGuard([]).resolve(path.resolve(cwd, target))).path;
  assertNotControlPath(resolved);
  if (
    !artifacts ||
    resolved === artifacts ||
    resolved.startsWith(`${artifacts}${path.sep}`) ||
    (mutation && /[/\\]\.omp[/\\]agent[/\\]sessions(?:[/\\]|$)/.test(resolved))
  )
    throw new Error(
      'OMP internal session artifacts are not editable through this feasibility build.',
    );
  return resolved;
}

const schemeReasons: Record<string, string> = {
  agent:
    'Subagent output is returned by the task tool result; read accepts local files and directories only.',
  file: 'Remove the file:// scheme and pass a plain local path; read accepts local files and directories only.',
};

function schemeReason(scheme: string): string {
  return (
    schemeReasons[scheme] ??
    `The ${scheme}:// URI scheme is not readable; read accepts local files and directories only.`
  );
}

export function readTarget(target: unknown): string {
  if (typeof target !== 'string' || !target || target.length > 4096 || /[\0\r\n]/.test(target))
    throw new Error('Read requires a bounded local filesystem path.');
  const scheme = /^([a-z][a-z\d+.-]*):\/\//i.exec(target)?.[1]?.toLowerCase();
  if (scheme) throw new Error(schemeReason(scheme));
  const plain = target.replace(/:(?:raw|\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*)$/, '');
  return plain.startsWith('~/') ? path.join(homedir(), plain.slice(2)) : plain;
}

export async function checkedReadPath(
  target: string,
  cwd: string,
  artifacts = process.env.VS_OMP_ARTIFACTS_ROOT,
): Promise<string> {
  const resolved = await resolvePath(readTarget(target), cwd, artifacts, false);
  const metadata = await stat(resolved);
  if (!metadata.isFile() && !metadata.isDirectory())
    throw new Error('Only regular files and directories can be read.');
  return resolved;
}

export function readLineRanges(target: unknown): Array<[number, number]> | undefined {
  const match =
    typeof target === 'string' ? target.match(/:((?:raw|\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*))$/) : null;
  if (!match) return undefined;
  if (match[1] === 'raw') return undefined;
  return match[1]!.split(',').map((part) => {
    const [start, end] = part.split('-').map(Number);
    return [start!, end ?? start!];
  });
}

export function lineNumbersForRead(target: unknown, count: number): number[] {
  if (count <= 0) return [];
  const ranges = readLineRanges(target);
  if (!ranges) return Array.from({ length: count }, (_, index) => index + 1);
  const lines = new Set<number>();
  for (const [start, end] of ranges)
    for (let line = Math.max(1, start); line <= Math.min(count, end); line++) lines.add(line);
  return [...lines].sort((left, right) => left - right);
}
