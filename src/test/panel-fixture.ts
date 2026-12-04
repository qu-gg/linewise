import type { TestContext } from 'node:test';

export interface PanelFixture {
  viewType: string;
  title: string;
  active: boolean;
  visible: boolean;
  webview: { html: string };
  reveal(): void;
  onDidDispose(listener: () => void): { dispose(): void };
  onDidChangeViewState(listener: () => void): { dispose(): void };
  dispose(): void;
  change(visible?: boolean): void;
}

export const panels: PanelFixture[] = [];

export function installPanels(
  context: TestContext,
  vscode: typeof import('vscode'),
): PanelFixture[] {
  if (!('createWebviewPanel' in vscode.window))
    Object.assign(vscode.window, { createWebviewPanel: () => undefined });
  panels.length = 0;
  context.mock.method(vscode.window, 'createWebviewPanel', (viewType: string, title: string) => {
    const disposed = new Set<() => void>();
    const changed = new Set<() => void>();
    const panel: PanelFixture = {
      viewType,
      title,
      active: true,
      visible: true,
      webview: { html: '' },
      reveal() {
        panel.active = true;
        panel.visible = true;
      },
      onDidDispose(listener) {
        disposed.add(listener);
        return { dispose: () => disposed.delete(listener) };
      },
      onDidChangeViewState(listener) {
        changed.add(listener);
        return { dispose: () => changed.delete(listener) };
      },
      dispose() {
        for (const listener of [...disposed]) listener();
      },
      change(visible = true) {
        panel.visible = visible;
        for (const listener of changed) listener();
      },
    };
    panels.push(panel);
    return panel;
  });
  return panels;
}
