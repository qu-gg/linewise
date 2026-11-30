import * as vscode from 'vscode';
import { hostUriKey, type HostIdentity } from './host-identity.js';

export function assertWorkspaceRoot(
  identity: HostIdentity,
  folders: readonly vscode.WorkspaceFolder[],
  root: vscode.WorkspaceFolder,
): void {
  let current: string;
  try {
    current = hostUriKey(identity, root.uri);
  } catch {
    throw new Error('The workspace root changed during connection.');
  }
  if (!folders.some((folder) => workspaceKey(identity, folder) === current))
    throw new Error('The workspace root changed during connection.');
}

export function savedWorkspaceRoot(
  identity: HostIdentity,
  folders: readonly vscode.WorkspaceFolder[],
  sessionRoot: string,
): vscode.WorkspaceFolder {
  let saved: vscode.Uri;
  try {
    saved = vscode.Uri.parse(sessionRoot);
  } catch {
    throw new Error("This session's folder is no longer open. Reopen it or start a new session.");
  }
  if (!belongsToHost(identity, saved))
    throw new Error(
      `This session belongs to ${saved.authority || saved.scheme}; reopen it on that workspace host.`,
    );
  const key = hostUriKey(identity, saved);
  const original = folders.find((folder) => workspaceKey(identity, folder) === key);
  if (!original)
    throw new Error("This session's folder is no longer open. Reopen it or start a new session.");
  return original;
}

function workspaceKey(identity: HostIdentity, folder: vscode.WorkspaceFolder): string | undefined {
  try {
    return hostUriKey(identity, folder.uri);
  } catch {
    return undefined;
  }
}

function belongsToHost(identity: HostIdentity, uri: vscode.Uri): boolean {
  return identity.kind === 'remote'
    ? uri.scheme === 'vscode-remote' && uri.authority === identity.authority
    : uri.scheme === 'file' && !uri.authority;
}
