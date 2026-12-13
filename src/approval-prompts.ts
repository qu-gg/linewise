import path from 'node:path';
import { createTwoFilesPatch } from 'diff';
import type { ApprovalPrompt } from './approvals.js';
import { canonicalTempRoot } from './path-guard.js';
import type { Approval, FileGrant, FileOperation } from './review-types.js';
import { insidePath } from './review-types.js';
import type { TerminalCommand } from './terminal.js';
import type { BrowserRequest } from './browser-policy.js';
import type { MemoryWriteRequest } from './memory-write-policy.js';
import type { MemoryPresentation } from './memory-status.js';

export function visible(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}]/gu, (character) => {
    if (character === '\n' || character === '\t') return character;
    const code = character.codePointAt(0)!;
    return code <= 0xffff
      ? `\\u${code.toString(16).padStart(4, '0')}`
      : `\\u{${code.toString(16)}}`;
  });
}

function display(value: unknown): string {
  return visible(JSON.stringify(value, null, 2));
}

function commandPreview(command: Readonly<TerminalCommand>): string {
  const shell = ['bash', 'sh', 'dash'].includes(path.basename(command.command));
  const [first, second, third] = command.args;
  if (shell && command.args.length === 2 && ['-c', '-lc'].includes(first!)) return visible(second!);
  if (shell && command.args.length === 3 && first === '-l' && second === '-c')
    return visible(third!);
  return [command.command, ...command.args].map((argument) => display(argument)).join(' ');
}

export function commandApproval(command: Readonly<TerminalCommand>): ApprovalPrompt {
  return {
    kind: 'command',
    title: `Run ${visible(path.basename(command.command))} command?`,
    summary: commandPreview(command),
    cwd: visible(command.cwd),
    notice: 'Not sandboxed. Allow applies once; allowing all commands covers this session only.',
    grants: ['commands-session'],
    configurable: true,
    details: [
      `Executable: ${display(command.command)}`,
      `Arguments: ${display(command.args)}`,
      `Working directory: ${display(command.cwd)}`,
      `Environment overrides: ${display(command.env)}`,
      'Commands can change files outside the workspace, access host credentials or send data. They are not sandboxed. File and external side effects are not covered by Keep/Discard or conversation rewind. Review resulting files in Source Control.',
      'Only ordinary path/home/user/locale/terminal/temp variables are inherited. Explicit shell arguments can run arbitrary scripts. Approval applies once to this command only. Allowing all commands in this session keeps explicit deny/ask rules and the YOLO safety denylist.',
    ].join('\n\n'),
  };
}

export function browserApproval(request: BrowserRequest, executablePath?: string): ApprovalPrompt {
  return {
    kind: 'command',
    title: 'Allow Owned Browser Action?',
    summary: `Browser: ${request.action}`,
    details: JSON.stringify({
      executable: executablePath || 'Playwright-managed Chromium',
      request,
    }),
    notice:
      'Isolated OMP-owned browser only, not existing tabs or profiles. Allow Once approves this action only. Allow All Browser Actions in This Session covers owned-browser open/navigate/history/interaction/viewport actions for this exact session and owner; it does not approve commands, fetch, reads or file changes. Approved interactions may click or type into password fields; password values are never read back or attached. Stop, disconnect, reload, workspace-trust or session change, history rollback and Close Owned Browser revoke that session grant. Browser actions are not an OS or network sandbox: click, fill, press and select can submit forms, trigger purchases or transactions, send data or authenticate to a site. Page state and network activity persist, page content is untrusted, and server-side effects are not undone by Keep/Discard, Stop or rewind.',
    grants: ['browser-session'],
    configurable: false,
  };
}

export interface FileApprovalOptions {
  grants?: readonly FileGrant[];
  tempRoot?: string;
}

function usableRoot(value: string | undefined): string | undefined {
  return value &&
    path.isAbsolute(value) &&
    !value.includes('\0') &&
    !value.split(/[\\/]/).includes('..')
    ? path.normalize(value)
    : undefined;
}

function fileDetails(operation: FileOperation): string {
  return operation.kind === 'read'
    ? 'The requested file content will be sent to the configured model provider.'
    : createTwoFilesPatch(
        operation.path,
        operation.destination ?? operation.path,
        operation.before ?? '',
        operation.after ?? '',
      );
}

function approvalTempRoot(
  operation: FileOperation,
  options: FileApprovalOptions,
): string | undefined {
  if (operation.kind === 'read') return undefined;
  const usable = usableRoot(options.tempRoot);
  if (usable !== undefined) return usable;
  return options.tempRoot ? undefined : canonicalTempRoot();
}

function underTempRoot(operation: FileOperation, root: string | undefined): boolean {
  if (operation.kind === 'read' || root === undefined) return false;
  if (!insidePath(root, operation.path)) return false;
  return (
    operation.kind !== 'move' ||
    (operation.destination !== undefined && insidePath(root, operation.destination))
  );
}

function eligibleGrants(operation: FileOperation, underTemp: boolean): readonly FileGrant[] {
  if (operation.kind === 'read') return ['read-session'];
  return underTemp ? ['temp-write-session', 'write-session'] : ['write-session'];
}

function offeredGrants(
  eligible: readonly FileGrant[],
  requested?: readonly FileGrant[],
): readonly FileGrant[] {
  return requested ? eligible.filter((grant) => requested.includes(grant)) : eligible;
}

function fileNotice(operation: FileOperation, grants: readonly FileGrant[]): string {
  if (operation.kind === 'read')
    return grants.includes('read-session')
      ? 'File content will be sent to the configured model. This session only; reads only. It does not authorize commands or writes.'
      : 'File content will be sent to the configured model. Allow applies once.';
  const sessionWrite = grants.includes('temp-write-session') || grants.includes('write-session');
  return sessionWrite
    ? 'Outside the workspace. This session only: outside-workspace create, edit, delete and move. It does not authorize commands, reads, fetch or browser actions.'
    : 'Outside the workspace. Allow applies once.';
}

export function fileApproval(
  operation: Parameters<Approval>[0],
  options: FileApprovalOptions = {},
): ApprovalPrompt {
  const root = approvalTempRoot(operation, options);
  const underTemp = underTempRoot(operation, root);
  const grants = offeredGrants(eligibleGrants(operation, underTemp), options.grants);
  return {
    kind: 'file',
    title: `Allow outside-workspace ${operation.kind}?`,
    summary: visible(operation.path),
    destination: operation.destination === undefined ? undefined : visible(operation.destination),
    details: visible(fileDetails(operation)),
    notice: fileNotice(operation, grants),
    grants,
    tempRoot:
      underTemp && grants.includes('temp-write-session') && root !== undefined
        ? visible(root)
        : undefined,
  };
}

function retainApproval(
  request: Extract<MemoryWriteRequest, { tool: 'retain' }>,
  base: string[],
): { summary: string; details: string[] } {
  const count = request.items.length;
  return {
    summary: `retain · ${count} ${count === 1 ? 'item' : 'items'}`,
    details: [
      ...base,
      `Operation: retain ${count} item${count === 1 ? '' : 's'}`,
      ...request.items
        .slice(0, 4)
        .map((item, index) =>
          [
            `Item ${index + 1}${item.scope ? ` · ${item.scope}` : ''}:`,
            visible(item.content.slice(0, 1200)),
            ...(item.context ? [`Context: ${visible(item.context.slice(0, 300))}`] : []),
          ].join('\n'),
        ),
      ...(count > 4 ? [`${count - 4} more item(s) are included in this approved batch.`] : []),
    ],
  };
}

function editApproval(
  request: Extract<MemoryWriteRequest, { tool: 'memory_edit' }>,
  base: string[],
): { summary: string; details: string[] } {
  return {
    summary: `memory_edit ${request.op} · ${visible(request.id)}`,
    details: [
      ...base,
      `Operation: memory_edit ${request.op}`,
      `Memory id: ${visible(request.id)}`,
      ...(request.replacement_id ? [`Replacement id: ${visible(request.replacement_id)}`] : []),
      ...(request.importance === undefined ? [] : [`Importance: ${request.importance}`]),
      ...(request.content === undefined
        ? []
        : [`Replacement content:\n${visible(request.content.slice(0, 2400))}`]),
    ],
  };
}

export function memoryApproval(
  request: MemoryWriteRequest,
  memory?: MemoryPresentation,
): ApprovalPrompt {
  const backend = memory?.effective ?? 'unknown';
  const scope = memory?.scope ?? 'unspecified';
  const base = [`Backend: ${visible(backend)}`, `Scope: ${visible(scope)}`];
  const preview =
    request.tool === 'retain' ? retainApproval(request, base) : editApproval(request, base);
  return {
    kind: 'memory',
    title: 'Allow Memory Changes?',
    summary: preview.summary,
    details: preview.details.join('\n\n'),
    notice:
      'Memory persists across conversations. Allow applies once; Skip writes nothing. Writes are not undone by Stop, conversation rewind, file review or browser revocation. Read-only recall and view actions do not prompt.',
    configurable: false,
  };
}
