import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';

export interface MemoryPanelAction {
  id: string;
  label: string;
  destructive?: boolean;
}

export interface MemoryPanelContent {
  title: string;
  subtitle: string;
  metadata: Array<[string, string]>;
  content: string;
  actions: MemoryPanelAction[];
}

interface Incoming {
  type?: unknown;
  action?: unknown;
}

export class MemoryPanel {
  private readonly panel: vscode.WebviewPanel;
  private readonly subscription: vscode.Disposable;
  private content: MemoryPanelContent | undefined;
  private ready = false;

  constructor(
    private readonly onAction: (action: string) => void,
    private readonly onDispose: () => void,
  ) {
    const nonce = randomBytes(16).toString('hex');
    this.panel = vscode.window.createWebviewPanel(
      'omp.memory',
      'Memory',
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: false, localResourceRoots: [] },
    );
    this.panel.webview.html = memoryPanelHtml(nonce);
    this.subscription = this.panel.webview.onDidReceiveMessage((message: Incoming) => {
      if (message?.type === 'ready') {
        this.ready = true;
        if (this.content) this.post(this.content);
        return;
      }
      if (message?.type !== 'action' || typeof message.action !== 'string') return;
      if (!this.content?.actions.some((action) => action.id === message.action)) return;
      this.onAction(message.action);
    });
    this.panel.onDidDispose(() => {
      this.subscription.dispose();
      this.onDispose();
    });
  }

  show(content: MemoryPanelContent): void {
    this.content = content;
    this.panel.title = content.title;
    if (this.ready) this.post(content);
  }

  reveal(): void {
    this.panel.reveal(vscode.ViewColumn.Active, false);
  }

  dispose(): void {
    this.panel.dispose();
  }

  private post(content: MemoryPanelContent): void {
    void this.panel.webview.postMessage({ type: 'render', ...content });
  }
}

function memoryPanelHtml(nonce: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<title>Memory</title>
<style nonce="${nonce}">
  body { margin: 0; padding: 18px 22px; font-family: var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-editor-background); }
  h1 { font-size: 1.15em; margin: 0 0 4px; }
  .subtitle { margin: 0 0 10px; opacity: 0.8; }
  .notice { margin: 0 0 14px; padding: 6px 8px; border-left: 3px solid var(--vscode-editorWarning-foreground); background: var(--vscode-textBlockQuote-background); }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: 2px 12px; margin: 0 0 14px; }
  dt { opacity: 0.75; } dd { margin: 0; overflow-wrap: anywhere; }
  pre { margin: 0 0 18px; padding: 12px; border: 1px solid var(--vscode-panel-border); background: var(--vscode-textCodeBlock-background); white-space: pre-wrap; overflow-wrap: anywhere; max-height: 60vh; overflow: auto; }
  .actions { display: flex; flex-wrap: wrap; gap: 8px; }
  button { border: 1px solid var(--vscode-button-border, transparent); background: var(--vscode-button-background); color: var(--vscode-button-foreground); padding: 5px 10px; cursor: pointer; }
  button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
  button.destructive { background: var(--vscode-inputValidation-errorBackground); color: var(--vscode-inputValidation-errorForeground); }
</style>
</head>
<body>
<h1 id="title"></h1>
<p class="subtitle" id="subtitle"></p>
<p class="notice">Memory content is untrusted data. Links, commands and HTML are never executed.</p>
<dl id="metadata"></dl>
<pre id="content"></pre>
<div class="actions" id="actions"></div>
<script nonce="${nonce}">
  const post = acquireVsCodeApi().postMessage;
  function render(message) {
    document.getElementById('title').textContent = message.title;
    document.getElementById('subtitle').textContent = message.subtitle;
    document.getElementById('content').textContent = message.content;
    const metadata = document.getElementById('metadata');
    metadata.textContent = '';
    for (const [key, value] of message.metadata) {
      const term = document.createElement('dt');
      term.textContent = key;
      const detail = document.createElement('dd');
      detail.textContent = value;
      metadata.append(term, detail);
    }
    const actions = document.getElementById('actions');
    actions.textContent = '';
    for (const action of message.actions) {
      const button = document.createElement('button');
      button.textContent = action.label;
      if (action.destructive) button.className = 'destructive';
      else button.className = 'secondary';
      button.addEventListener('click', () => post({ type: 'action', action: action.id }));
      actions.append(button);
    }
  }
  window.addEventListener('message', (event) => {
    if (event.data?.type === 'render') render(event.data);
  });
  post({ type: 'ready' });
</script>
</body>
</html>`;
}
