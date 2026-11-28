import path from 'node:path';
import { insidePath } from './review-types.js';

export const CONTROL_ROOT_ENV = [
  'VS_OMP_ARTIFACTS_ROOT',
  'VS_OMP_STORAGE_ROOT',
  'VS_OMP_EXTENSION_ROOT',
] as const;

type Environment = Record<string, string | undefined>;

function usableRoot(value: string | undefined): string | null {
  return value &&
    path.isAbsolute(value) &&
    !value.includes('\0') &&
    !value.split(/[\\/]/).includes('..')
    ? path.resolve(value)
    : null;
}

/**
 * Canonical control-plane roots configured for this process. Pure: it only
 * normalizes the environment values, it never touches the filesystem.
 */
export function controlRoots(env: Environment = process.env): string[] {
  const roots = CONTROL_ROOT_ENV.map((key) => usableRoot(env[key])).filter(
    (root): root is string => root !== null,
  );
  return [...new Set(roots)];
}

/**
 * True when a canonical filesystem path is the artifacts, storage or extension
 * root itself, or lives below one of them. Malformed input fails closed.
 */
export function isControlPath(
  canonicalPath: string,
  roots: readonly string[] = controlRoots(),
): boolean {
  if (
    !path.isAbsolute(canonicalPath) ||
    canonicalPath.includes('\0') ||
    canonicalPath.split(/[\\/]/).includes('..')
  )
    return true;
  return roots.some((root) => insidePath(root, canonicalPath));
}

export function assertNotControlPath(
  canonicalPath: string,
  roots: readonly string[] = controlRoots(),
): void {
  if (isControlPath(canonicalPath, roots))
    throw new Error(
      'OMP control-plane paths, including internal session artifacts, storage and extension files, are not accessible through this build.',
    );
}
