import { randomBytes, randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import { safeError } from './acp.js';
import type {
  BrowserActionStatus,
  BrowserFrame,
  BrowserFrameListener,
  BrowserPreview,
  BrowserUserAction,
} from './browser-live.js';
import type { BrowserMirror } from './browser.js';
import { browserContextSnapshot } from './context.js';
import type { Attachment } from './state.js';
import { browserViewHtml } from './browser-view-html.js';
import { browserViewMessage } from './browser-view-policy.js';

type ViewAction = Exclude<
  import('./browser-view-policy.js').BrowserViewMessage,
  { type: 'ready' | 'addToChat' | 'frameAck' | 'copySelection' | 'paste' | 'accessibility' }
>;

function userAction(request: ViewAction, pageId: string, revision: number): BrowserUserAction {
  switch (request.type) {
    case 'back':
    case 'forward':
    case 'reload':
      return { action: request.type, pageId, revision };
    case 'viewport':
      return {
        action: 'viewport',
        pageId,
        revision,
        width: request.width,
        height: request.height,
      };
  }
  return interactionAction(request, pageId, revision);
}

function interactionAction(
  request: Exclude<ViewAction, { type: 'back' | 'forward' | 'reload' | 'viewport' }>,
  pageId: string,
  revision: number,
): BrowserUserAction {
  switch (request.type) {
    case 'click':
      return { action: 'click', pageId, revision, x: request.x, y: request.y };
    case 'scroll':
      return {
        action: 'scroll',
        pageId,
        revision,
        x: request.x,
        y: request.y,
        deltaX: request.deltaX,
        deltaY: request.deltaY,
      };
    case 'key':
      return {
        action: 'key',
        pageId,
        revision,
        key: request.key,
        ctrlKey: request.ctrlKey,
        metaKey: request.metaKey,
        altKey: request.altKey,
        shiftKey: request.shiftKey,
      };
    case 'text':
      return { action: 'text', pageId, revision, text: request.text };
    case 'drag':
      return {
        action: 'drag',
        pageId,
        revision,
        x1: request.x1,
        y1: request.y1,
        x2: request.x2,
        y2: request.y2,
      };
    case 'find':
      return {
        action: 'find',
        pageId,
        revision,
        query: request.query,
        direction: request.direction,
      };
    case 'pick':
      return { action: 'pick', pageId, revision, x: request.x, y: request.y };
  }
}
export interface BrowserSource {
  readonly sessionId: string | undefined;
  mirror(): Promise<BrowserMirror | undefined>;
  onDidChange(listener: () => void): () => void;
  startFrames?(pageId: string, listener: BrowserFrameListener): Promise<() => Promise<void>>;
  onDidAction?(listener: (status: BrowserActionStatus) => void): () => void;
  interact?(action: BrowserUserAction): Promise<void>;
  preview?(action: BrowserUserAction): Promise<BrowserPreview>;
  selection?(pageId: string): Promise<string>;
  accessibility?(pageId: string): Promise<import('./browser-live.js').BrowserAccessibility>;
}

export interface BrowserViewOptions {
  attach?: (snapshot: Attachment) => Promise<void>;
  focusChat?: () => Promise<unknown>;
}

export class BrowserView implements vscode.Disposable {
  private panel?: vscode.WebviewPanel;
  private source?: BrowserSource;
  private unsubscribeSource?: () => void;
  private unsubscribeAction?: () => void;
  private readonly listeners: vscode.Disposable[] = [];
  private rendering = false;
  private pending = false;
  private nonce = '';
  private htmlKey = '';
  private mirror?: BrowserMirror;
  private framePageId?: string;
  private frameStop?: () => Promise<void>;
  private frameGeneration = 0;
  private frameSequence = 0;
  private readonly previews = new Map<string, BrowserPreview>();
  private framePending?: {
    sequence: number;
    resolve: () => void;
    timer: ReturnType<typeof setTimeout>;
  };

  constructor(private readonly options: BrowserViewOptions = {}) {}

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
    this.stopFrames();
    this.unsubscribeSource?.();
    this.unsubscribeAction?.();
    this.unsubscribeSource = undefined;
    this.unsubscribeAction = undefined;
    this.source = source;
    this.mirror = undefined;
    this.previews.clear();
    this.htmlKey = '';
    if (source) {
      this.unsubscribeSource = source.onDidChange(() => {
        void this.refresh();
      });
      this.unsubscribeAction = source.onDidAction?.((status) => {
        if (!this.mirror || !status.pageId || status.pageId === this.mirror.pageId)
          void this.post({
            type: 'status',
            ...status,
            selector: status.selector?.slice(0, 200),
          });
      });
    }
    if (!this.panel) return;
    if (source) void this.refresh();
    else void this.renderEmpty();
  }

  private create(): void {
    this.nonce = randomBytes(16).toString('hex');
    const panel = (this.panel = vscode.window.createWebviewPanel(
      'omp.browser',
      'Owned Browser',
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: false },
    ));
    panel.webview.html = browserViewHtml(undefined, undefined, undefined, this.nonce);
    this.listeners.push(
      panel.onDidDispose(() => this.close()),
      panel.onDidChangeViewState(() => {
        if (panel.visible) void this.refresh();
        else this.stopFrames();
      }),
      panel.webview.onDidReceiveMessage((message) => {
        void this.handle(message);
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
      const mirror = outcome.mirror;
      const key = `${current.sessionId ?? ''}|${mirror?.pageId ?? 'none'}`;
      if (this.htmlKey !== key) {
        this.stopFrames();
        this.htmlKey = key;
        this.nonce = randomBytes(16).toString('hex');
        this.mirror = undefined;
        this.previews.clear();
        this.panel.webview.html = browserViewHtml(
          mirror,
          current.sessionId,
          outcome.problem,
          this.nonce,
        );
      }
      if (
        this.mirror &&
        (this.mirror.pageId !== mirror?.pageId || this.mirror.revision !== mirror?.revision)
      ) {
        this.previews.clear();
        await this.post({ type: 'previewCleared' });
      }
      this.mirror = mirror;
      this.panel.title = mirror?.title ? `${mirror.title} (Owned Browser)` : 'Owned Browser';
      await this.post({
        type: 'state',
        pageId: mirror?.pageId,
        revision: mirror?.revision ?? 0,
        title: mirror?.title ?? 'Owned Browser',
        url: mirror?.url ?? '',
        data: mirror?.data,
        problem: outcome.problem,
      });
      if (!mirror) {
        this.stopFrames();
        return;
      }
      if (this.panel.visible && this.framePageId !== mirror.pageId) await this.startFrames(mirror);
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

  private async startFrames(mirror: BrowserMirror): Promise<void> {
    const source = this.source;
    if (!source?.startFrames) return;
    this.stopFrames();
    const generation = ++this.frameGeneration;
    const pageId = mirror.pageId;
    this.framePageId = pageId;
    try {
      const stop = await source.startFrames(pageId, async (frame) => {
        if (generation !== this.frameGeneration || this.framePageId !== pageId) return;
        await this.postFrame(frame);
      });
      if (generation !== this.frameGeneration || this.framePageId !== pageId) {
        await stop();
        return;
      }
      this.frameStop = stop;
    } catch (error) {
      if (generation === this.frameGeneration)
        await this.post({ type: 'notice', message: safeError(error) });
    }
  }

  private stopFrames(): void {
    this.frameGeneration += 1;
    const stop = this.frameStop;
    this.frameStop = undefined;
    this.framePageId = undefined;
    this.framePending?.resolve();
    if (stop) void stop().catch(() => {});
  }

  private async postFrame(frame: BrowserFrame): Promise<void> {
    const sequence = this.frameSequence++;
    const ack = new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (this.framePending?.sequence === sequence) this.framePending = undefined;
        resolve();
      }, 250);
      timer.unref?.();
      this.framePending = {
        sequence,
        resolve: () => {
          clearTimeout(timer);
          if (this.framePending?.sequence === sequence) this.framePending = undefined;
          resolve();
        },
        timer,
      };
    });
    await this.post({
      type: 'frame',
      sequence,
      pageId: frame.pageId,
      data: frame.data,
      mimeType: frame.mimeType,
      width: frame.width,
      height: frame.height,
      untrusted: true,
    });
    await ack;
  }

  private acknowledgeFrame(sequence: number): void {
    if (this.framePending?.sequence === sequence) this.framePending.resolve();
  }

  private async post(message: unknown): Promise<void> {
    if (!this.panel) return;
    await this.panel.webview.postMessage(message);
  }

  private async renderEmpty(): Promise<void> {
    if (!this.panel) return;
    this.nonce = randomBytes(16).toString('hex');
    this.htmlKey = 'none';
    this.mirror = undefined;
    this.stopFrames();
    this.panel.title = 'Owned Browser';
    this.panel.webview.html = browserViewHtml(undefined, undefined, undefined, this.nonce);
  }

  private async handle(message: unknown): Promise<void> {
    const parsed = browserViewMessage.safeParse(message);
    if (!parsed.success) return;
    const request = parsed.data;
    switch (request.type) {
      case 'ready':
        await this.refresh();
        return;
      case 'frameAck':
        this.acknowledgeFrame(request.sequence);
        return;
      case 'addToChat':
        await this.addToChat(request.token);
        return;
    }
    const mirror = this.mirror;
    if (!mirror) return;
    if (request.revision !== mirror.revision) {
      await this.post({
        type: 'notice',
        message: 'The browser page changed; retry from the current frame.',
      });
      return;
    }
    switch (request.type) {
      case 'copySelection':
        await this.copySelection(mirror);
        return;
      case 'paste':
        await this.paste(mirror);
        return;
      case 'accessibility':
        await this.showAccessibility(mirror);
        return;
    }
    await this.perform(request, mirror);
  }

  private async addToChat(token: string): Promise<void> {
    const preview = this.previews.get(token);
    if (
      !preview ||
      !this.mirror ||
      preview.pageId !== this.mirror.pageId ||
      preview.revision !== this.mirror.revision
    ) {
      this.previews.clear();
      await this.post({ type: 'notice', message: 'That element is stale; pick it again.' });
      return;
    }
    try {
      await this.options.attach?.(browserContextSnapshot(preview));
      this.previews.clear();
      await this.post({ type: 'previewCleared' });
      await this.options.focusChat?.();
    } catch (error) {
      await this.post({ type: 'notice', message: safeError(error) });
    }
  }

  private async copySelection(mirror: BrowserMirror): Promise<void> {
    try {
      const text = (await this.source?.selection?.(mirror.pageId)) ?? '';
      if (!text) {
        await this.post({ type: 'notice', message: 'No page text is selected.' });
        return;
      }
      await vscode.env.clipboard.writeText(text);
      await this.post({
        type: 'status',
        action: 'copy',
        phase: 'end',
        message: 'Copied selected page text.',
      });
    } catch (error) {
      await this.post({ type: 'notice', message: safeError(error) });
    }
  }

  private async paste(mirror: BrowserMirror): Promise<void> {
    try {
      const text = (await vscode.env.clipboard.readText()).slice(0, 16_000);
      if (!text) {
        await this.post({ type: 'notice', message: 'The clipboard is empty.' });
        return;
      }
      await this.source?.interact?.({
        action: 'text',
        pageId: mirror.pageId,
        revision: mirror.revision,
        text,
      });
    } catch (error) {
      await this.post({ type: 'notice', message: safeError(error) });
    }
  }

  private async showAccessibility(mirror: BrowserMirror): Promise<void> {
    try {
      const tree = await this.source?.accessibility?.(mirror.pageId);
      await this.post({
        type: 'accessibility',
        text: tree?.text ?? 'No accessibility nodes were reported.',
        nodes: tree?.nodes ?? 0,
      });
    } catch (error) {
      await this.post({ type: 'notice', message: safeError(error) });
    }
  }

  private async perform(request: ViewAction, mirror: BrowserMirror): Promise<void> {
    if (!this.source?.interact) return;
    const action = userAction(request, mirror.pageId, mirror.revision);
    try {
      if (request.type === 'pick') {
        if (!this.source.preview) throw new Error('Element picking is unavailable.');
        const preview = await this.source.preview(action);
        const token = randomUUID();
        this.previews.clear();
        this.previews.set(token, preview);
        await this.post({
          type: 'preview',
          token,
          label: preview.label,
          selector: preview.selector,
          text: preview.text,
          url: preview.url,
        });
        return;
      }
      await this.source.interact(action);
    } catch (error) {
      await this.post({ type: 'notice', message: safeError(error) });
    }
  }
  private close(): void {
    this.stopFrames();
    this.unsubscribeSource?.();
    this.unsubscribeAction?.();
    this.unsubscribeSource = undefined;
    this.unsubscribeAction = undefined;
    this.source = undefined;
    this.panel = undefined;
    this.mirror = undefined;
    this.previews.clear();
    this.htmlKey = '';
    for (const listener of this.listeners.splice(0)) listener.dispose();
  }

  dispose(): void {
    const panel = this.panel;
    this.close();
    panel?.dispose();
    this.rendering = false;
  }
}
