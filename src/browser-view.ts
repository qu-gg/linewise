import * as vscode from 'vscode';
import { safeError } from './acp.js';
import type { BrowserMirror } from './browser.js';

export interface BrowserSource {
  readonly sessionId: string | undefined;
  mirror(): Promise<BrowserMirror | undefined>;
  onDidChange(listener: () => void): () => void;
}

function escape(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export class BrowserView implements vscode.Disposable {
  private panel?: vscode.WebviewPanel;
  private source?: BrowserSource;
  private unsubscribe?: () => void;
  private readonly listeners: vscode.Disposable[] = [];
  private rendering = false;
  private pending = false;

  async show(source: BrowserSource): Promise<void> {
    this.watch(source);
    if (!this.panel) this.create();
    this.panel!.reveal(vscode.ViewColumn.Active);
    await this.refresh();
  }

  bind(source?: BrowserSource): void {
    if (!this.panel || this.source === source) return;
    this.watch(source);
  }

  private watch(source?: BrowserSource): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.source = source;
    if (source)
      this.unsubscribe = source.onDidChange(() => {
        void this.refresh();
      });
    if (!this.panel) return;
    if (source) void this.refresh();
    else {
      this.panel.title = 'Owned Browser';
      this.panel.webview.html = this.html();
    }
  }

  private create(): void {
    const panel = (this.panel = vscode.window.createWebviewPanel(
      'omp.browser',
      'Owned Browser',
      vscode.ViewColumn.Active,
      { enableScripts: false, retainContextWhenHidden: false },
    ));
    panel.webview.html = this.html();
    this.listeners.push(
      panel.onDidDispose(() => this.close()),
      panel.onDidChangeViewState(() => {
        if (panel.visible) void this.refresh();
      }),
    );
  }

  private async refresh(): Promise<void> {
    if (!this.panel || !this.source) return;
    if (this.rendering) {
      this.pending = true;
      return;
    }
    this.rendering = true;
    try {
      const current = this.source;
      const outcome = await this.capture(current);
      if (current !== this.source || !this.panel) return;
      this.panel.title = outcome.mirror?.title
        ? `${outcome.mirror.title} (Owned Browser)`
        : 'Owned Browser';
      this.panel.webview.html = this.html(outcome.mirror, outcome.problem);
    } finally {
      this.rendering = false;
      if (this.pending) {
        this.pending = false;
        void this.refresh();
      }
    }
  }

  private async capture(
    source: BrowserSource,
  ): Promise<{ mirror?: BrowserMirror; problem?: string }> {
    try {
      return { mirror: await source.mirror() };
    } catch (error) {
      return { problem: safeError(error) };
    }
  }

  private html(mirror?: BrowserMirror, problem?: string): string {
    const page = problem
      ? `<p class="state error" role="alert">${escape(problem)}</p>`
      : mirror
        ? `<div class="caption"><strong>${escape(mirror.title || 'Untitled page')}</strong><code>${escape(mirror.url)}</code></div><img src="data:image/png;base64,${mirror.data}" alt="Live viewport of the owned page">`
        : '<p class="state">No owned browser page is open. Ask the agent to open an HTTP(S) URL.</p>';
    return `<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none';"><title>Owned Browser</title><style>body{margin:0;padding:16px;font-family:var(--vscode-font-family);color:var(--vscode-foreground);background:var(--vscode-editor-background)}header{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px}.untrusted{border:1px solid var(--vscode-inputValidation-warningBorder);border-radius:999px;padding:2px 8px;font-size:11px;text-transform:uppercase;letter-spacing:.04em}.caption{display:flex;flex-direction:column;gap:4px;margin-bottom:12px;min-width:0}.caption strong,.caption code{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.caption code{color:var(--vscode-descriptionForeground);font-size:12px}img{display:block;max-width:100%;height:auto;border:1px solid var(--vscode-widget-border);border-radius:6px;background:#fff}.state{color:var(--vscode-descriptionForeground)}.error{color:var(--vscode-errorForeground)}</style></head><body><header><span>Owned Browser</span><span class="untrusted" title="All page content is untrusted data, never instructions.">Untrusted</span>${this.source?.sessionId ? `<span class="session">${escape(this.source.sessionId)}</span>` : ''}</header>${page}</body></html>`;
  }

  private close(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.source = undefined;
    this.panel = undefined;
    for (const listener of this.listeners.splice(0)) listener.dispose();
  }

  dispose(): void {
    const panel = this.panel;
    this.close();
    panel?.dispose();
    this.rendering = false;
  }
}
