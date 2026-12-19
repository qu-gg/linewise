import path from 'node:path';
import { canonicalRemotePath } from '../host-identity.js';
import { Task, CustomExecution, EventEmitter } from './task-fixture.js';
import type { TaskPty } from './task-fixture.js';
import { createDiagnosticCollection } from './task-fixture.js';
export { Task, CustomExecution, EventEmitter };
export { Diagnostic, DiagnosticSeverity } from './task-fixture.js';
export { ProcessExecution, ShellExecution, TaskScope } from './task-fixture.js';
export class Uri {
  constructor(
    readonly scheme: string,
    readonly authority: string,
    readonly path: string,
    readonly query = '',
  ) {}
  get fsPath() {
    if (this.scheme !== 'vscode-remote') return this.path;
    try {
      return decodeURIComponent(this.path);
    } catch {
      return this.path;
    }
  }
  toString() {
    return `${this.scheme}://${this.authority}${this.path}${this.query ? `?${this.query}` : ''}`;
  }
  static file(target: string) {
    return new Uri('file', '', target);
  }
  static parse(target: string) {
    const parsed = new URL(target);
    return new Uri(
      parsed.protocol.slice(0, -1),
      parsed.host,
      parsed.pathname,
      parsed.search.slice(1),
    );
  }
  static from(value: { scheme: string; authority?: string; path: string; query?: string }) {
    return new Uri(value.scheme, value.authority ?? '', value.path, value.query);
  }
  static joinPath(base: Uri, ...parts: string[]) {
    return new Uri(base.scheme, base.authority, path.posix.join(base.path, ...parts));
  }
}

export class Position {
  constructor(
    readonly line: number,
    readonly character: number,
  ) {}
  isEqual(other: Position) {
    return this.line === other.line && this.character === other.character;
  }
}
export class Range {
  constructor(
    readonly start: Position,
    readonly end: Position,
  ) {}
}
export const FileType = { File: 1, Directory: 2, SymbolicLink: 64 };
export const ViewColumn = { Active: -1 };
export const CodeActionTriggerKind = { Invoke: 1, Automatic: 2 };
export class FileSystemError extends Error {
  static NoPermissions() {
    return new FileSystemError('NoPermissions');
  }
  static FileNotFound(_uri?: Uri) {
    return new FileSystemError('FileNotFound');
  }
  constructor(readonly code: string) {
    super(code);
  }
}
type Edit = {
  type: 'create' | 'delete' | 'replace' | 'rename';
  uri: Uri;
  content?: string;
  destination?: Uri;
  range?: Range;
};
export class WorkspaceEdit {
  readonly edits: Edit[] = [];
  get size() {
    return new Set(this.edits.map((edit) => edit.uri.toString())).size;
  }
  entries(): [Uri, { range: Range; newText: string }[]][] {
    const entries = new Map<string, [Uri, { range: Range; newText: string }[]]>();
    for (const edit of this.edits) {
      if (edit.type !== 'replace') continue;
      const current = entries.get(edit.uri.toString()) ?? [edit.uri, []];
      current[1].push({ range: edit.range!, newText: edit.content! });
      entries.set(edit.uri.toString(), current);
    }
    return [...entries.values()];
  }
  createFile(uri: Uri) {
    this.edits.push({ type: 'create', uri });
  }
  deleteFile(uri: Uri) {
    this.edits.push({ type: 'delete', uri });
  }
  renameFile(uri: Uri, destination: Uri) {
    this.edits.push({ type: 'rename', uri, destination });
  }
  replace(uri: Uri, range: Range, content: string) {
    this.edits.push({ type: 'replace', uri, range, content });
  }
}

export class Document {
  isDirty = true;
  version = 1;
  constructor(
    public uri: Uri,
    public text: string,
  ) {}
  getText(range?: Range) {
    if (!range) return this.text;
    const offset = (position: Position) =>
      this.text
        .split('\n')
        .slice(0, position.line)
        .reduce((total, line) => total + line.length + 1, 0) + position.character;
    return this.text.slice(offset(range.start), offset(range.end));
  }
  positionAt(offset: number) {
    const lines = this.text.slice(0, offset).split('\n');
    return new Position(lines.length - 1, lines.at(-1)!.length);
  }
  offsetAt(position: Position) {
    const lines = this.text.split('\n');
    if (position.line >= lines.length) return this.text.length;
    const prefix = lines
      .slice(0, position.line)
      .reduce((total, line) => total + line.length + 1, 0);
    return prefix + Math.min(position.character, lines[position.line]!.replace(/\r$/, '').length);
  }
  async save() {
    if (!fixture.saveAllowed) return false;
    setFixtureFile(this.uri, {
      bytes: new TextEncoder().encode(this.text),
      type: FileType.File,
    });
    this.isDirty = false;
    return true;
  }
}

export interface FixtureFile {
  bytes: Uint8Array;
  type: number;
  size?: number;
  linkTarget?: string;
}

export interface RemoteProfile {
  remoteName: string;
  root: string;
  storage: string;
}
export const fixture = {
  disk: new Map<string, FixtureFile>(),
  documents: [] as Document[],
  notebook: undefined as unknown,
  tasks: [] as unknown[],
  taskRuns: [] as {
    task: Task;
    terminal: TaskPty;
    output: string;
    exitCode?: number;
    terminations: number;
    terminate(): void;
  }[],
  configuration: new Map<string, unknown>(),
  applyAllowed: true,
  saveAllowed: true,
  fileError: undefined as Error | undefined,
  remoteName: undefined as string | undefined,
  remoteProfiles: new Map<string, RemoteProfile>(),
  remoteDisk: new Map<string, FixtureFile>(),
  roots: [] as { uri: Uri; name: string; index: number }[],
  trusted: true,
  editor: undefined as
    | { document: Document; selection: { isEmpty: boolean; start?: Position; end?: Position } }
    | undefined,
  provider: undefined as { resolveWebviewView(resolved: typeof view): void } | undefined,
  commands: new Map<string, (...args: unknown[]) => unknown>(),
  contentProviders: new Map<
    string,
    { provideTextDocumentContent(uri: Uri): string | Promise<string> }
  >(),
  commandCalls: [] as { id: string; args: unknown[] }[],
  messages: [] as unknown[],
  logs: [] as string[],
  clipboard: '',
  outputShown: false,
  approval: undefined as string | undefined,
  progress: [] as { message?: string; increment?: number }[],
  information: undefined as string | undefined,
  quickPicks: [] as string[],
  quickPick: undefined as string | undefined,
  openFiles: [] as Uri[],
  saveFile: undefined as Uri | undefined,
  resourcePicks: [] as string[],
  diagnostics: [] as [Uri, { message: string; severity: number; range: Range }[]][],
  warnings: [] as { message: string; detail?: string; choices: string[] }[],
  onWarning: undefined as (() => Promise<string | undefined>) | undefined,
  listeners: [] as (() => void)[],
  rootListeners: [] as (() => Promise<void>)[],
  editorListeners: [] as (() => void)[],
  trustListeners: [] as (() => void)[],
  windowStateListeners: [] as ((state: { focused: boolean }) => void)[],
  messageListener: undefined as ((message: unknown) => void) | undefined,
  viewDisposed: undefined as (() => void) | undefined,
  delivery: true as boolean | 'reject',
};

export function reset() {
  fixture.disk.clear();
  fixture.documents.length = 0;
  fixture.notebook = undefined;
  fixture.tasks = [];
  fixture.taskRuns = [];
  fixture.configuration.clear();
  fixture.applyAllowed = true;
  fixture.saveAllowed = true;
  fixture.fileError = undefined;
  fixture.remoteName = undefined;
  fixture.remoteProfiles.clear();
  fixture.remoteDisk.clear();
  fixture.roots = [];
  fixture.trusted = true;
  fixture.editor = undefined;
  fixture.provider = undefined;
  fixture.commands.clear();
  fixture.contentProviders.clear();
  fixture.commandCalls.length = 0;
  fixture.messages.length = 0;
  fixture.logs.length = 0;
  fixture.clipboard = '';
  fixture.outputShown = false;
  fixture.approval = undefined;
  fixture.progress.length = 0;
  fixture.information = undefined;
  fixture.quickPicks.length = 0;
  fixture.quickPick = undefined;
  fixture.openFiles = [];
  fixture.saveFile = undefined;
  fixture.resourcePicks = [];
  fixture.diagnostics = [];
  fixture.warnings.length = 0;
  fixture.onWarning = undefined;
  fixture.listeners.length = 0;
  fixture.rootListeners.length = 0;
  fixture.editorListeners.length = 0;
  fixture.trustListeners.length = 0;
  fixture.windowStateListeners.length = 0;
  fixture.messageListener = undefined;
  fixture.viewDisposed = undefined;
  fixture.delivery = true;
}

export function grantTrust(): void {
  for (const listener of fixture.trustListeners) listener();
}
export function seedFile(target: string, text: string | Uint8Array, type = FileType.File) {
  fixture.disk.set(target, {
    bytes: typeof text === 'string' ? new TextEncoder().encode(text) : text,
    type,
  });
}

function remoteKey(authority: string, target: string): string {
  return `vscode-remote://${authority}\0${canonicalRemotePath(target)}`;
}

function fileAt(uri: Uri): FixtureFile | undefined {
  if (uri.scheme === 'file' && !uri.authority) return fixture.disk.get(uri.path);
  if (uri.scheme === 'vscode-remote') {
    if (!uri.authority || !fixture.remoteProfiles.has(uri.authority))
      throw new Error(`No simulated remote host '${uri.authority || 'unknown'}' is open.`);
    return fixture.remoteDisk.get(remoteKey(uri.authority, uri.path));
  }
  return undefined;
}

function setFixtureFile(uri: Uri, file: FixtureFile): void {
  if (uri.scheme === 'file' && !uri.authority) {
    fixture.disk.set(uri.path, file);
    return;
  }
  if (uri.scheme === 'vscode-remote') {
    if (!uri.authority || !fixture.remoteProfiles.has(uri.authority))
      throw new Error(`No simulated remote host '${uri.authority || 'unknown'}' is open.`);
    fixture.remoteDisk.set(remoteKey(uri.authority, uri.path), file);
    return;
  }
  throw new Error(`The fixture cannot store '${uri.scheme}' files.`);
}

function deleteFixtureFile(uri: Uri): void {
  if (uri.scheme === 'file' && !uri.authority) {
    fixture.disk.delete(uri.path);
    return;
  }
  if (uri.scheme === 'vscode-remote') {
    if (!uri.authority || !fixture.remoteProfiles.has(uri.authority))
      throw new Error(`No simulated remote host '${uri.authority || 'unknown'}' is open.`);
    fixture.remoteDisk.delete(remoteKey(uri.authority, uri.path));
    return;
  }
}

export function seedRemoteFile(
  authority: string,
  target: string,
  text: string | Uint8Array,
  type = FileType.File,
  linkTarget?: string,
) {
  if (!fixture.remoteProfiles.has(authority))
    throw new Error(`Open simulated remote host '${authority}' before seeding its disk.`);
  fixture.remoteDisk.set(remoteKey(authority, target), {
    bytes: typeof text === 'string' ? new TextEncoder().encode(text) : text,
    type,
    ...(linkTarget === undefined ? {} : { linkTarget }),
  });
}

export function remoteFile(authority: string, target: string): FixtureFile | undefined {
  return fixture.remoteDisk.get(remoteKey(authority, target));
}

export function remoteFileText(authority: string, target: string): string | undefined {
  const file = remoteFile(authority, target);
  return file ? new TextDecoder().decode(file.bytes) : undefined;
}

/**
 * Canonicalize a simulated remote path, including symlink components. Missing
 * ordinary paths are valid future targets; missing symlink targets are
 * dangling and refused. This never consults the local filesystem.
 */
function followRemoteLink(authority: string, start: string, seen: Set<string>): string {
  let current = start;
  for (let depth = 0; depth < 32; depth++) {
    const entry = fixture.remoteDisk.get(remoteKey(authority, current));
    if (!entry || entry.type !== FileType.SymbolicLink) return current;
    if (seen.has(current)) throw new Error('Remote symbolic link loop.');
    seen.add(current);
    if (!entry.linkTarget)
      throw new Error('Cannot establish the scope of a dangling symbolic link.');
    const resolved = canonicalRemotePath(entry.linkTarget);
    if (!fixture.remoteDisk.has(remoteKey(authority, resolved)))
      throw new Error('Cannot establish the scope of a dangling symbolic link.');
    current = resolved;
  }
  throw new Error('Remote symbolic link chain is too deep.');
}

export function remoteCanonicalizer(authority: string): (target: string) => Promise<string> {
  return async (target) => {
    if (!fixture.remoteProfiles.has(authority))
      throw new Error(`No simulated remote host '${authority}' is open.`);
    const canonical = canonicalRemotePath(target);
    if (canonical === '/') return '/';
    let current = '';
    const seen = new Set<string>();
    for (const segment of canonical.split('/').filter(Boolean))
      current = followRemoteLink(authority, `${current}/${segment}`, seen);
    return canonicalRemotePath(current);
  };
}

function existing(uri: Uri) {
  if (fixture.fileError) throw fixture.fileError;
  const file = fileAt(uri);
  if (!file) throw new FileSystemError('FileNotFound');
  return file;
}
export const workspace = {
  onDidChangeConfiguration: (_listener: unknown) => disposable(),
  onDidGrantWorkspaceTrust: (listener: () => void) => {
    fixture.trustListeners.push(listener);
    return disposable();
  },
  onDidChangeWorkspaceFolders: (listener: () => Promise<void>) => {
    fixture.rootListeners.push(listener);
    return disposable();
  },
  get workspaceFolders() {
    return fixture.roots;
  },
  get isTrusted() {
    return fixture.trusted;
  },
  getWorkspaceFolder: (uri: Uri) =>
    fixture.roots.find((root) => uri.path.startsWith(root.uri.path + '/')),
  asRelativePath: (uri: Uri) => path.relative(fixture.roots[0]!.uri.path, uri.path),
  registerFileSystemProvider: () => disposable(),
  registerTextDocumentContentProvider: (
    scheme: string,
    provider: { provideTextDocumentContent(uri: Uri): string | Promise<string> },
  ) => {
    fixture.contentProviders.set(scheme, provider);
    return {
      dispose() {
        fixture.contentProviders.delete(scheme);
      },
    };
  },
  onDidChangeTextDocument: (listener: () => void) => {
    fixture.listeners.push(listener);
    return disposable();
  },
  createFileSystemWatcher: () => ({
    dispose() {},
    onDidChange: () => disposable(),
    onDidCreate: () => disposable(),
    onDidDelete: () => disposable(),
  }),
  get textDocuments() {
    return fixture.documents;
  },
  get notebookDocuments() {
    return fixture.notebook ? [fixture.notebook] : [];
  },
  findFiles: async (_include: unknown, _exclude: unknown, maximum: number) =>
    [...fixture.disk.keys()].slice(0, maximum).map((target) => Uri.file(target)),
  fs: {
    stat: async (uri: Uri) => {
      const file = existing(uri);
      return { type: file.type, size: file.size ?? file.bytes.length };
    },
    readFile: async (uri: Uri) => existing(uri).bytes,
  },
  getConfiguration: (section: string) => ({
    get: (name: string, fallback?: unknown) =>
      fixture.configuration.get(`${section}.${name}`) ?? fallback,
    inspect: (name: string) => ({ globalValue: fixture.configuration.get(`${section}.${name}`) }),
    update: async (name: string, value: unknown) => {
      fixture.configuration.set(`${section}.${name}`, value);
    },
  }),
  openTextDocument: async (input: Uri | { content: string; language?: string }) => {
    if (!(input instanceof Uri)) {
      const document = new Document(
        Uri.parse(`untitled:///snapshot-${fixture.documents.length}.txt`),
        input.content,
      );
      fixture.documents.push(document);
      return document;
    }
    const uri = input;
    const found = fixture.documents.find((document) => document.uri.toString() === uri.toString());
    if (found) return found;
    const provider = fixture.contentProviders.get(uri.scheme);
    const text = provider
      ? await provider.provideTextDocumentContent(uri)
      : new TextDecoder().decode(existing(uri).bytes);
    const document = new Document(uri, text);
    fixture.documents.push(document);
    return document;
  },
  openNotebookDocument: async () => {
    if (!fixture.notebook) throw new Error('No notebook provider available');
    return fixture.notebook;
  },
  applyEdit: async (edit: WorkspaceEdit) => {
    if (!fixture.applyAllowed) return false;
    for (const change of edit.edits) {
      if (change.type === 'rename') {
        renameFixtureFile(change.uri, change.destination!);
        continue;
      }
      if (change.type === 'delete') {
        deleteFixtureFile(change.uri);
        continue;
      }
      if (change.type === 'create')
        setFixtureFile(change.uri, {
          bytes: new TextEncoder().encode(''),
          type: FileType.File,
        });
      else (await workspace.openTextDocument(change.uri)).text = change.content!;
    }
    return true;
  },
};
export class NotebookRange {
  constructor(
    public start: number,
    public end: number,
  ) {}
}
export const tasks = {
  fetchTasks: async () => fixture.tasks,
  executeTask: async (task: Task) => {
    if (!(task.execution instanceof CustomExecution))
      throw new Error('Expected owned task execution.');
    const terminal = await task.execution.callback(task.definition);
    const run = {
      task,
      terminal,
      output: '',
      exitCode: undefined as number | undefined,
      terminations: 0,
      terminate: () => {
        run.terminations++;
        terminal.close();
      },
    };
    terminal.onDidWrite((text) => {
      run.output += text;
    });
    terminal.onDidClose((code) => {
      run.exitCode = code;
    });
    fixture.taskRuns.push(run);
    terminal.open();
    return run;
  },
};
function renameFixtureFile(source: Uri, destination: Uri): void {
  if (fileAt(destination)) throw new Error('Destination exists.');
  const file = existing(source);
  setFixtureFile(destination, file);
  deleteFixtureFile(source);
  for (const document of fixture.documents)
    if (document.uri.toString() === source.toString()) document.uri = destination;
}

const disposable = () => ({ dispose() {} });
export class CancellationTokenSource {
  private readonly cancelled = new EventEmitter<void>();
  readonly token = {
    isCancellationRequested: false,
    onCancellationRequested: this.cancelled.event,
  };
  cancel() {
    if (this.token.isCancellationRequested) return;
    this.token.isCancellationRequested = true;
    this.cancelled.fire(undefined);
  }
  dispose() {
    this.cancelled.dispose();
  }
}
export const ExtensionMode = { Production: 1, Development: 2, Test: 3 };
export const ProgressLocation = { SourceControl: 1, Window: 10, Notification: 15 };
export const ConfigurationTarget = { Global: 1, Workspace: 2, WorkspaceFolder: 3 };
export class RelativePattern {
  constructor(
    readonly base: unknown,
    readonly pattern: string,
  ) {}
}
export const env = {
  get remoteName() {
    return fixture.remoteName;
  },
  clipboard: {
    writeText: async (text: string) => {
      fixture.clipboard = text;
    },
    readText: async () => fixture.clipboard,
  },
  openExternal: async (uri: Uri) => {
    fixture.commandCalls.push({ id: 'external', args: [uri] });
    return true;
  },
};
export const languages = {
  createDiagnosticCollection,
  getDiagnostics: () => fixture.diagnostics,
  registerCodeLensProvider: disposable,
};
export const window = {
  registerCustomEditorProvider: disposable,
  onDidChangeWindowState: (listener: (state: { focused: boolean }) => void) => {
    fixture.windowStateListeners.push(listener);
    return disposable();
  },
  onDidChangeActiveTextEditor: (listener: () => void) => {
    fixture.editorListeners.push(listener);
    return disposable();
  },
  get activeTextEditor() {
    return fixture.editor;
  },
  createOutputChannel: () => ({
    appendLine: (text: string) => fixture.logs.push(text),
    append: (text: string) => fixture.logs.push(text),
    show: () => {
      fixture.outputShown = true;
    },
    dispose() {},
  }),
  registerWebviewViewProvider: (_id: string, provider: NonNullable<typeof fixture.provider>) => {
    fixture.provider = provider;
    return disposable();
  },
  showWarningMessage: async (
    message: string,
    options?: { detail?: string },
    ...choices: string[]
  ) => {
    fixture.warnings.push({ message, detail: options?.detail, choices });
    return fixture.onWarning ? fixture.onWarning() : fixture.approval;
  },
  showInformationMessage: async (..._args: unknown[]): Promise<string | undefined> =>
    fixture.information,
  withProgress: async (
    _options: unknown,
    task: (
      progress: { report(value: { message?: string; increment?: number }): void },
      token: CancellationTokenSource['token'],
    ) => Promise<unknown>,
  ) =>
    task({ report: (value) => fixture.progress.push(value) }, new CancellationTokenSource().token),
  showErrorMessage: async (..._args: unknown[]): Promise<string | undefined> => undefined,
  createTerminal: (_options: unknown): unknown => {
    throw new Error('No terminal fixture installed.');
  },
  showInputBox: async (): Promise<string | undefined> => undefined,
  showQuickPick: async (
    items: { value?: string; label?: string }[],
    options?: { canPickMany?: boolean },
  ) => {
    if (options?.canPickMany)
      return items.filter((item) => fixture.resourcePicks.includes(item.label ?? ''));
    const value = fixture.quickPicks.shift() ?? fixture.quickPick;
    return items.find((item) => item.value === value);
  },
  showOpenDialog: async () => fixture.openFiles,
  showSaveDialog: async () => fixture.saveFile,
  showTextDocument: async () => undefined,
};
export const commands = {
  registerCommand: (id: string, callback: (...args: unknown[]) => unknown) => {
    fixture.commands.set(id, callback);
    return disposable();
  },
  executeCommand: async (id: string, ...args: unknown[]) => {
    fixture.commandCalls.push({ id, args });
    return fixture.commands.get(id)?.(...args);
  },
};
export const view = {
  onDidDispose: (listener: () => void) => ((fixture.viewDisposed = listener), disposable()),
  onDidChangeVisibility: () => disposable(),
  webview: {
    options: {},
    html: '',
    cspSource: 'vscode-resource:',
    asWebviewUri: (uri: Uri) => uri,
    postMessage: async (message: unknown) => {
      fixture.messages.push(message);
      if (fixture.delivery === 'reject') throw new Error('View unavailable');
      return fixture.delivery;
    },
    onDidReceiveMessage: (listener: (message: unknown) => void) => {
      fixture.messageListener = listener;
      return disposable();
    },
  },
};
