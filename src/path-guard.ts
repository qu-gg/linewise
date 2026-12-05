import { realpathSync } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { assertNotControlPath, controlRoots } from './control-paths.js';

export { assertNotControlPath } from './control-paths.js';

/** Canonical temp root shared by enforcement and the approval prompt. */
export function canonicalTempRoot(
  resolve: (target: string) => string = realpathSync,
): string | undefined {
  try {
    return resolve(tmpdir());
  } catch {
    return undefined;
  }
}

export type CanonicalPath = (target: string) => Promise<string>;

/** Canonicalize against the process filesystem, including not-yet-created paths. */
export async function canonicalFsPath(target: string): Promise<string> {
  try {
    return await realpath(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const metadata = await lstat(target).catch((failure) => {
      if ((failure as NodeJS.ErrnoException).code !== 'ENOENT') throw failure;
      return null;
    });
    if (metadata?.isSymbolicLink())
      throw new Error('Cannot establish the scope of a dangling symbolic link.', {
        cause: error,
      });
    const parent = path.dirname(target);
    if (parent === target) throw error;
    return path.join(await canonicalFsPath(parent), path.basename(target));
  }
}

export class PathGuard {
  private roots: readonly string[];

  constructor(
    roots: readonly string[],
    private readonly controls: readonly string[] = controlRoots(),
    private readonly canonicalize: CanonicalPath = canonicalFsPath,
  ) {
    this.roots = [...roots];
  }

  setWorkspaceRoots(roots: readonly string[]): void {
    this.roots = [...roots];
  }

  async authorizeRead(
    target: string,
    approve: (target: string) => Promise<boolean>,
    signal?: AbortSignal,
    approvedPath?: string,
  ): Promise<string> {
    signal?.throwIfAborted();
    const scope = await this.resolve(target);
    if (!scope.inside && scope.path !== approvedPath && !(await approve(scope.path)))
      throw new Error('Outside-workspace read was not approved.');
    signal?.throwIfAborted();
    if ((await this.resolve(target)).path !== scope.path)
      throw new Error('Filesystem target changed during read approval.');
    return scope.path;
  }

  async resolve(target: string): Promise<{ path: string; inside: boolean }> {
    if (!path.isAbsolute(target) || target.includes('\0') || target.split(/[\\/]/).includes('..')) {
      throw new Error('Only absolute filesystem paths without traversal are supported.');
    }
    const resolved = await this.canonicalize(target);
    const canonicalControls = await Promise.all(
      this.controls.map((root) => this.canonicalize(root).catch(() => path.resolve(root))),
    );
    assertNotControlPath(resolved, canonicalControls);
    const roots = await Promise.all(this.roots.map((root) => this.canonicalize(root)));
    const inside = roots.some((root) => isInsideRoot(root, resolved));
    return { path: resolved, inside };
  }
}

export function isInsideRoot(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
  );
}
