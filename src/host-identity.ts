import path from 'node:path';

/** Structural subset of a VS Code URI needed to identify and compare hosts. */
export interface HostUriLike {
  readonly scheme: string;
  readonly authority: string;
  readonly path: string;
}

export type HostIdentity =
  | { readonly kind: 'local' }
  | { readonly kind: 'remote'; readonly remoteName: string; readonly authority: string };

export interface HostIdentityInput {
  readonly remoteName?: string | undefined;
  readonly roots?: readonly HostUriLike[] | undefined;
  readonly storage?: readonly (HostUriLike | undefined)[] | undefined;
}

const remoteNamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const invalidAuthority = /[\s/\\?#\0]/;

function uriDescription(uri: HostUriLike): string {
  return uri.authority
    ? `${uri.scheme}://${uri.authority}${uri.path}`
    : `${uri.scheme}:${uri.path}`;
}

function assertRemoteAuthority(remoteName: string, authority: string): void {
  if (!authority || invalidAuthority.test(authority))
    throw new Error(`Remote authority '${authority}' is not a supported workspace host identity.`);
  if (authority !== remoteName && !authority.startsWith(`${remoteName}+`))
    throw new Error(
      `Remote name '${remoteName}' does not match workspace authority '${authority}'.`,
    );
}

/**
 * Derive the current window's execution host from VS Code's remote name, the
 * open workspace roots, and extension storage URIs. This is deliberately
 * strict: a remote window may not borrow a local root, a local window may not
 * use remote storage, and one window may not mix authorities.
 */
export function identifyHost(input: HostIdentityInput): HostIdentity {
  const remoteName = input.remoteName?.trim() || undefined;
  const roots = input.roots ?? [];
  const storage = (input.storage ?? []).filter((uri): uri is HostUriLike => uri !== undefined);
  return remoteName ? remoteIdentity(remoteName, roots, storage) : localIdentity(roots, storage);
}

function localIdentity(
  roots: readonly HostUriLike[],
  storage: readonly HostUriLike[],
): HostIdentity {
  for (const uri of roots) {
    if (uri.scheme !== 'file' || uri.authority)
      throw new Error(
        `Only local filesystem roots are supported on the local host; found ${uriDescription(uri)}.`,
      );
  }
  for (const uri of storage) {
    if (!['file', 'vscode-userdata'].includes(uri.scheme) || uri.authority)
      throw new Error(
        `Only local file or vscode-userdata storage is supported on the local host; found ${uriDescription(uri)}.`,
      );
  }
  return { kind: 'local' };
}

function rootAuthority(remoteName: string, roots: readonly HostUriLike[]): string | undefined {
  let authority: string | undefined;
  for (const root of roots) {
    if (root.scheme !== 'vscode-remote' || !root.authority)
      throw new Error(
        `A ${remoteName} window requires vscode-remote workspace roots, not ${uriDescription(root)}.`,
      );
    if (authority && authority !== root.authority)
      throw new Error(
        `Mixed remote authorities '${authority}' and '${root.authority}' are not supported in one window.`,
      );
    authority = root.authority;
  }
  return authority;
}

function storageAuthority(
  remoteName: string,
  storage: readonly HostUriLike[],
  workspaceAuthority: string | undefined,
): string | undefined {
  let authority = workspaceAuthority;
  for (const uri of storage) {
    if (uri.scheme !== 'vscode-remote' || !uri.authority)
      throw new Error(
        `Storage for ${remoteName} must use the remote host authority, not ${uriDescription(uri)}.`,
      );
    if (authority && authority !== uri.authority)
      throw new Error(
        `Storage authority '${uri.authority}' does not match workspace authority '${authority}'.`,
      );
    authority = uri.authority;
  }
  return authority;
}

function remoteIdentity(
  remoteName: string,
  roots: readonly HostUriLike[],
  storage: readonly HostUriLike[],
): HostIdentity {
  if (!remoteNamePattern.test(remoteName))
    throw new Error(
      `Remote name '${remoteName}' is ambiguous; expected a VS Code remote name such as ssh-remote.`,
    );
  const authority = storageAuthority(remoteName, storage, rootAuthority(remoteName, roots));
  if (!authority)
    throw new Error(`The ${remoteName} window has no remote workspace or storage identity.`);
  assertRemoteAuthority(remoteName, authority);
  return { kind: 'remote', remoteName, authority };
}

/** Stable display identity for snapshots, preflight, and diagnostics. */
export function hostLabel(identity: HostIdentity): string {
  return identity.kind === 'local' ? 'Local' : identity.authority;
}

/** Storage marker identity; never compare storage directories without it. */
export function hostStorageKey(identity: HostIdentity): string {
  return identity.kind === 'local'
    ? 'local'
    : `remote:${identity.remoteName}:${identity.authority}`;
}

function describeHostKey(key: string): string {
  if (key === 'local') return 'the local host';
  const parts = key.split(':');
  return parts.length === 3 && parts[0] === 'remote'
    ? `remote host '${parts[2]}'`
    : `host '${key}'`;
}

export function describeStorageHost(key: string): string {
  return describeHostKey(key);
}

/**
 * A local file path or a remote host path. Remote paths use VS Code URI path
 * rules: percent-decoded once, POSIX-normalized, Unicode NFC, case preserved.
 */
export function canonicalHostPath(raw: string, kind: HostIdentity['kind'] = 'remote'): string {
  if (kind === 'remote') return canonicalRemotePath(raw);
  if (raw.includes('\0')) throw new Error('Paths cannot contain NUL bytes.');
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    throw new Error('Path percent-encoding is invalid.');
  }
  if (decoded.includes('\0')) throw new Error('Paths cannot contain NUL bytes.');
  if (decoded.split('/').includes('..'))
    throw new Error('Paths cannot contain traversal segments.');
  const normalized = path.posix.normalize(decoded);
  return (
    normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized
  ).normalize('NFC');
}

const encodedSeparator = /%(?:2f|5c|00)/i;

/**
 * Canonical remote path. Reject encoded separators before decoding so a single
 * path segment cannot become a traversal or a different host path.
 */
export function canonicalRemotePath(raw: string): string {
  if (!raw.startsWith('/')) throw new Error('Remote paths must be absolute POSIX paths.');
  if (raw.includes('\0')) throw new Error('Remote paths cannot contain NUL bytes.');
  if (encodedSeparator.test(raw))
    throw new Error('Remote paths cannot contain encoded separators or NUL bytes.');
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    throw new Error('Remote path percent-encoding is invalid.');
  }
  if (decoded.includes('\0') || decoded.includes('\\'))
    throw new Error('Remote paths cannot contain NUL bytes or backslashes.');
  if (decoded.split('/').includes('..'))
    throw new Error('Remote paths cannot contain traversal segments.');
  const normalized = path.posix.normalize(decoded);
  return (
    normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized
  ).normalize('NFC');
}

export function hostUriKey(identity: HostIdentity, uri: HostUriLike): string {
  assertHostUri(identity, uri, 'URI');
  return `${uri.scheme}://${uri.authority}${canonicalHostPath(uri.path, identity.kind)}`;
}

export function assertHostUri(
  identity: HostIdentity,
  uri: HostUriLike,
  subject: string,
  role: 'storage' | 'other' = 'other',
): void {
  if (identity.kind === 'local') {
    const schemes = role === 'storage' ? ['file', 'vscode-userdata'] : ['file'];
    if (!schemes.includes(uri.scheme) || uri.authority)
      throw new Error(`The ${subject} belongs to ${uriDescription(uri)}, not this local window.`);
    return;
  }
  if (uri.scheme !== 'vscode-remote' || uri.authority !== identity.authority)
    throw new Error(
      `The ${subject} belongs to ${uriDescription(uri)}, not remote host '${identity.authority}'.`,
    );
}

export function isHostPathInside(root: string, target: string): boolean {
  const relative = path.posix.relative(root, target);
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.posix.sep}`) &&
      relative !== '..' &&
      !path.posix.isAbsolute(relative))
  );
}
