import * as vscode from 'vscode';
import type { ReadTextFileRequest, WriteTextFileRequest } from '@agentclientprotocol/sdk';
import { ChildRegistry, type ChildEntry } from './child-registry.js';
import { introducesShebang, SHEBANG_ERROR } from './file-policy.js';
import type { ReviewJournal } from './review.js';
import type { WorkspaceFiles } from './workspace.js';
import type { ToolScope } from './cleanup-recovery.js';

export type ChildScope = ToolScope & {
  registry?: ChildRegistry;
  reads: Set<string>;
  publishChildren?: (turnId: string, children: ChildEntry[]) => void;
};

function usable(scope: ChildScope): boolean {
  return (
    scope.valid() &&
    vscode.workspace.isTrusted &&
    Boolean(vscode.workspace.workspaceFolders?.some((folder) => folder.uri.fsPath === scope.cwd))
  );
}

export function childScope<T extends ChildScope>(
  scope: T | undefined,
  sessionId: string,
): T | undefined {
  if (!scope || scope.sessionId === sessionId || !scope.registry?.has(sessionId)) return;
  scope.signal.throwIfAborted();
  if (!usable(scope)) throw new Error('The trusted workspace root is no longer available.');
  return scope;
}

export function requestScope<T extends ChildScope>(
  scope: T | undefined,
  sessionId: string,
  current: (id: string) => T,
): T | undefined {
  return scope?.sessionId === sessionId ? current(sessionId) : childScope(scope, sessionId);
}

export async function startChildRegistry<T extends ChildScope>(
  scope: T,
  directory: string,
  onChildren: (turnId: string, children: ChildEntry[]) => void,
): Promise<void> {
  scope.publishChildren = onChildren;
  scope.registry = new ChildRegistry(directory, (children) => {
    if (scope.valid()) scope.publishChildren?.(scope.turnId ?? '', children);
  });
  await scope.registry.start();
}

export function stopChildRegistry(scope: ChildScope | undefined): void {
  const children = scope?.registry?.retire() ?? [];
  if (scope && children.length) scope.publishChildren?.(scope.turnId ?? '', children);
}

export async function readBridged(
  scope: ChildScope | undefined,
  request: ReadTextFileRequest,
  journal: Pick<ReviewJournal, 'read'>,
  current: (id: string) => ChildScope,
): Promise<string> {
  const active = requestScope(scope, request.sessionId, current);
  if (!active) throw new Error('No active prompt owns this tool request.');
  const approved = active.reads.delete(request.path) ? request.path : undefined;
  const text = await journal.read(request.path, active.signal, approved, active.owner);
  if (requestScope(scope, request.sessionId, current) !== active)
    throw new Error('Tool request belongs to a retired prompt.');
  return text
    .split('\n')
    .slice(
      (request.line ?? 1) - 1,
      (request.line ?? 1) - 1 + (request.limit ?? Number.MAX_SAFE_INTEGER),
    )
    .join('\n');
}

export async function writeBridged(
  scope: ChildScope | undefined,
  request: WriteTextFileRequest,
  files: Pick<WorkspaceFiles, 'normalize'> & Partial<Pick<WorkspaceFiles, 'read'>>,
  journal: Pick<ReviewJournal, 'write'>,
  current: (id: string) => ChildScope,
): Promise<void> {
  const active = requestScope(scope, request.sessionId, current);
  if (!active) throw new Error('No active prompt owns this tool request.');
  const child = active.sessionId === request.sessionId ? undefined : request.sessionId;
  const content = await files.normalize(request.path, request.content);
  const previous = await files.read?.(request.path);
  if (introducesShebang(previous, content)) throw new Error(SHEBANG_ERROR);
  if (requestScope(scope, request.sessionId, current) !== active)
    throw new Error('Tool request belongs to a retired prompt.');
  await journal.write(active.owner, request.path, content, active.signal, undefined, {
    turnId: active.turnId,
    tool: 'write',
    ...(child ? { child: { sessionId: child } } : {}),
  });
}
