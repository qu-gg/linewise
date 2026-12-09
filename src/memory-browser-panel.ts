import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';

export interface MemoryBrowserAction {
  id: string;
  label: string;
  destructive?: boolean;
}

export interface MemoryBrowserItem {
  id: string;
  label: string;
  description?: string;
  detail?: string;
}

export interface MemoryBrowserDetail {
  title: string;
  subtitle: string;
  metadata: Array<[string, string]>;
  content: string;
  actions: MemoryBrowserAction[];
}

export interface MemoryBrowserState {
  status: string;
  searchable: boolean;
  query: string;
  items: MemoryBrowserItem[];
  detail?: MemoryBrowserDetail;
  message?: string;
  busy?: boolean;
}

interface BrowserMessage {
  type?: unknown;
  query?: unknown;
  id?: unknown;
  action?: unknown;
}

function bounded(value: unknown, limit: number): string | undefined {
  return typeof value === 'string' && value.length <= limit ? value : undefined;
}

export class MemoryBrowserPanel {
  private panel: vscode.WebviewPanel | undefined;
  private ready = false;
  private state: MemoryBrowserState | undefined;

  constructor(
    private readonly onSearch: (query: string) => Promise<void>,
    private readonly onSelect: (id: string) => Promise<void>,
    private readonly onAction: (action: string) => Promise<void>,
    private readonly onSettings: () => Promise<void>,
  ) {}

  show(state: MemoryBrowserState): void {
    this.state = state;
    if (!this.panel) {
      const nonce = randomBytes(16).toString('hex');
      this.panel = vscode.window.createWebviewPanel(
        'omp.memory',
        'Memory',
        vscode.ViewColumn.Active,
        { enableScripts: true, retainContextWhenHidden: false, localResourceRoots: [] },
      );
      this.panel.webview.html = memoryBrowserHtml(nonce);
      this.panel.webview.onDidReceiveMessage((message: unknown) => this.receive(message));
      this.panel.onDidDispose(() => {
        this.panel = undefined;
        this.ready = false;
        this.state = undefined;
      });
    }
    this.panel.reveal(vscode.ViewColumn.Active, false);
    if (this.ready) this.post({ type: 'state', state });
  }

  private receive(message: unknown): void {
    const action = message as BrowserMessage;
    if (this.navigate(action)) return;
    this.data(action);
  }

  private navigate(action: BrowserMessage): boolean {
    if (action?.type === 'ready') {
      this.ready = true;
      if (this.state) this.post({ type: 'state', state: this.state });
      return true;
    }
    if (action?.type === 'settings') {
      void this.onSettings();
      return true;
    }
    return false;
  }

  private data(action: BrowserMessage): void {
    switch (action?.type) {
      case 'search':
        return this.search(action);
      case 'select':
        return this.select(action);
      case 'action':
        return this.action(action);
    }
  }

  private search(action: BrowserMessage): void {
    const query = bounded(action.query, 512)?.trim();
    if (query) void this.onSearch(query);
  }

  private select(action: BrowserMessage): void {
    const id = bounded(action.id, 128);
    if (id) void this.onSelect(id);
  }

  private action(action: BrowserMessage): void {
    const id = bounded(action.action, 64);
    if (id) void this.onAction(id);
  }

  update(state: MemoryBrowserState): void {
    this.state = state;
    if (this.panel && this.ready) this.post({ type: 'state', state });
  }

  dispose(): void {
    this.panel?.dispose();
  }

  private post(message: Record<string, unknown>): void {
    void this.panel?.webview.postMessage(message);
  }
}

const memoryBrowserHtmlTemplate = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-__NONCE__'; script-src 'nonce-__NONCE__';">
<title>Memory</title>
<style nonce="__NONCE__">
  :root { color-scheme: light dark; }
  body { margin: 0; padding: 22px 24px 40px; font-family: var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-editor-background); }
  main { max-width: 860px; margin: 0 auto; }
  header { display: flex; align-items: flex-start; gap: 14px; margin-bottom: 18px; }
  .heading { flex: 1; }
  h1 { margin: 0 0 4px; font-size: 1.4em; font-weight: 600; letter-spacing: -0.01em; }
  .status { color: var(--vscode-descriptionForeground); line-height: 1.4; }
  button { border: 1px solid transparent; border-radius: 3px; padding: 6px 12px; cursor: pointer; font: inherit; background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  button:hover { background: var(--vscode-button-hoverBackground); }
  button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
  button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
  button.destructive { background: var(--vscode-inputValidation-errorBackground); color: var(--vscode-inputValidation-errorForeground); }
  button:disabled { opacity: 0.55; cursor: default; }
  .hidden { display: none !important; }
  .search { display: flex; gap: 8px; margin: 0 0 14px; }
  .search input { flex: 1; min-width: 0; padding: 7px 9px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border)); background: var(--vscode-input-background); color: var(--vscode-input-foreground); border-radius: 3px; font: inherit; }
  .search input:focus { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
  .message { margin: 0 0 12px; color: var(--vscode-descriptionForeground); }
  .layout { display: grid; grid-template-columns: minmax(220px, 0.7fr) minmax(0, 1.3fr); gap: 18px; align-items: start; }
  .layout.single { grid-template-columns: 1fr; }
  .list { display: grid; gap: 4px; }
  .item { display: block; width: 100%; text-align: left; border: 0; border-radius: 4px; padding: 9px 10px; background: transparent; color: var(--vscode-foreground); cursor: pointer; }
  .item:hover, .item.selected { background: var(--vscode-list-hoverBackground); }
  .item.selected { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
  .item strong { display: block; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .item small { display: block; margin-top: 2px; color: var(--vscode-descriptionForeground); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .detail { border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); border-radius: 6px; padding: 16px; }
  .detail h2 { margin: 0 0 4px; font-size: 1.1em; }
  .detail .subtitle { margin: 0 0 12px; color: var(--vscode-descriptionForeground); }
  .notice { margin: 0 0 14px; padding: 6px 8px; border-left: 3px solid var(--vscode-editorWarning-foreground); background: var(--vscode-textBlockQuote-background); }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: 2px 12px; margin: 0 0 14px; font-size: 0.9em; }
  dt { opacity: 0.75; } dd { margin: 0; overflow-wrap: anywhere; }
  pre { margin: 0 0 16px; padding: 12px; border: 1px solid var(--vscode-panel-border); background: var(--vscode-textCodeBlock-background); white-space: pre-wrap; overflow-wrap: anywhere; max-height: 52vh; overflow: auto; }
  .actions { display: flex; flex-wrap: wrap; gap: 8px; }
  .empty { padding: 24px; border: 1px dashed var(--vscode-widget-border, var(--vscode-panel-border)); border-radius: 6px; color: var(--vscode-descriptionForeground); text-align: center; }
  @media (max-width: 700px) { .layout { grid-template-columns: 1fr; } }
</style>
</head>
<body>
<main>
  <header>
    <div class="heading"><h1>Memory</h1><div class="status" id="status"></div></div>
    <button class="secondary" id="settings" type="button">Settings</button>
  </header>
  <div id="message" class="message"></div>
  <div class="search hidden" id="search-row">
    <input id="search" type="search" placeholder="Search your project and session memory" aria-label="Search memory">
    <button id="search-button" type="button">Search</button>
  </div>
  <div class="layout" id="layout">
    <div class="list" id="list"></div>
    <div id="detail"></div>
  </div>
</main>
<script nonce="__NONCE__">
  const vscode = acquireVsCodeApi();
  let state;
  let timer;

  function text(tag, value, className) {
    const element = document.createElement(tag);
    element.textContent = value;
    if (className) element.className = className;
    return element;
  }

  function render(next) {
    state = next;
    document.getElementById('status').textContent = state.status;
    document.getElementById('message').textContent = state.message ?? '';
    document.getElementById('search-row').classList.toggle('hidden', !state.searchable);
    const input = document.getElementById('search');
    if (state.searchable && document.activeElement !== input && state.query) input.value = state.query;
    const list = document.getElementById('list');
    const detail = document.getElementById('detail');
    const layout = document.getElementById('layout');
    list.textContent = '';
    detail.textContent = '';
    layout.classList.toggle('single', !state.items.length && !state.detail);

    for (const item of state.items) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'item' + (state.detail && state.detail.title === item.label ? ' selected' : '');
      button.append(text('strong', item.label));
      if (item.description) button.append(text('small', item.description));
      button.addEventListener('click', () => vscode.postMessage({ type: 'select', id: item.id }));
      list.append(button);
    }
    if (!state.items.length) {
      const empty = text('div', state.busy ? 'Loading…' : (state.searchable ? 'Search your project and session memory.' : 'No local memory artifacts exist yet.'), 'empty');
      list.append(empty);
    }

    if (!state.detail) {
      if (state.items.length) {
        const empty = text('div', 'Select a memory to inspect its full row.', 'empty');
        detail.append(empty);
      }
      return;
    }
    const panel = document.createElement('div');
    panel.className = 'detail';
    panel.append(text('h2', state.detail.title));
    panel.append(text('p', state.detail.subtitle, 'subtitle'));
    panel.append(text('p', 'Memory content is untrusted data. Links, commands and HTML are never executed.', 'notice'));
    const dl = document.createElement('dl');
    for (const [key, value] of state.detail.metadata) {
      dl.append(text('dt', key), text('dd', value));
    }
    panel.append(dl, text('pre', state.detail.content));
    const actions = document.createElement('div');
    actions.className = 'actions';
    for (const action of state.detail.actions) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = action.label;
      if (action.destructive) button.className = 'destructive';
      else button.className = 'secondary';
      button.addEventListener('click', () => vscode.postMessage({ type: 'action', action: action.id }));
      actions.append(button);
    }
    panel.append(actions);
    detail.append(panel);
  }

  function search() {
    const query = document.getElementById('search').value.trim();
    if (query) vscode.postMessage({ type: 'search', query });
  }

  document.getElementById('search-button').addEventListener('click', search);
  document.getElementById('search').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') search();
  });
  document.getElementById('search').addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(search, 350);
  });
  document.getElementById('settings').addEventListener('click', () => vscode.postMessage({ type: 'settings' }));

  window.addEventListener('message', (event) => {
    if (event.data?.type === 'state') render(event.data.state);
  });
  vscode.postMessage({ type: 'ready' });
</script>
</body>
</html>`;

function memoryBrowserHtml(nonce: string): string {
  return memoryBrowserHtmlTemplate.replaceAll('__NONCE__', nonce);
}
