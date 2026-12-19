import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import type { MemoryPolicy } from './memory-policy.js';

export type MemoryAuto = 'inherit' | true | false;

export interface MemorySettingsSelection {
  policy: MemoryPolicy;
  autoRecall: MemoryAuto;
  autoRetain: MemoryAuto;
}

export interface MemorySettingsPanelState {
  workspace: string;
  policy: MemoryPolicy;
  autoRecall: MemoryAuto;
  autoRetain: MemoryAuto;
  effective: string;
  connected: boolean;
  available: boolean;
}

interface ApplyMessage extends MemorySettingsSelection {
  type: 'apply';
}

interface ActionMessage {
  type: 'cancel' | 'openMemories' | 'ready';
}

function isAuto(value: unknown): value is MemoryAuto {
  return value === 'inherit' || value === true || value === false;
}

function selection(value: unknown): MemorySettingsSelection | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const message = value as Partial<ApplyMessage>;
  if (message.type !== 'apply') return undefined;
  if (
    !['inherit', 'off', 'project', 'project-shared', 'profile-shared', 'local-files'].includes(
      String(message.policy),
    )
  )
    return undefined;
  if (!isAuto(message.autoRecall) || !isAuto(message.autoRetain)) return undefined;
  return {
    policy: message.policy as MemoryPolicy,
    autoRecall: message.autoRecall,
    autoRetain: message.autoRetain,
  };
}

export class MemorySettingsPanel {
  private panel: vscode.WebviewPanel | undefined;
  private ready = false;
  private state: MemorySettingsPanelState | undefined;
  private saving = false;

  constructor(
    private readonly onApply: (
      selection: MemorySettingsSelection,
    ) => Promise<{ state: MemorySettingsPanelState; message: string } | undefined>,
    private readonly onCancel: () => void,
    private readonly onOpenMemories: () => Promise<void>,
  ) {}

  show(state: MemorySettingsPanelState): void {
    this.state = state;
    if (!this.panel) {
      const nonce = randomBytes(16).toString('hex');
      this.panel = vscode.window.createWebviewPanel(
        'omp.memorySettings',
        'Memory',
        vscode.ViewColumn.Active,
        { enableScripts: true, retainContextWhenHidden: false, localResourceRoots: [] },
      );
      this.panel.webview.html = memorySettingsHtml(nonce);
      this.panel.webview.onDidReceiveMessage((message: unknown) => {
        const action = message as Partial<ActionMessage>;
        if (action?.type === 'ready') {
          this.ready = true;
          if (this.state) this.post({ type: 'state', state: this.state });
          return;
        }
        if (action?.type === 'cancel') {
          this.onCancel();
          return;
        }
        if (action?.type === 'openMemories') {
          void this.onOpenMemories();
          return;
        }
        const picked = selection(message);
        if (!picked || this.saving) return;
        this.saving = true;
        void this.apply(picked);
      });
      this.panel.onDidDispose(() => {
        this.panel = undefined;
        this.ready = false;
        this.state = undefined;
        this.saving = false;
      });
    }
    this.panel.reveal(vscode.ViewColumn.Active, false);
    if (this.ready) this.post({ type: 'state', state });
  }

  dispose(): void {
    this.panel?.dispose();
  }

  private async apply(picked: MemorySettingsSelection): Promise<void> {
    try {
      const result = await this.onApply(picked);
      if (!result) {
        this.post({ type: 'cancelled', message: 'No changes saved.' });
        return;
      }
      this.state = result.state;
      this.post({ type: 'saved', state: result.state, message: result.message });
    } catch (error) {
      this.post({
        type: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      this.saving = false;
    }
  }

  private post(message: Record<string, unknown>): void {
    void this.panel?.webview.postMessage(message);
  }
}

const memorySettingsHtmlTemplate = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-__NONCE__'; script-src 'nonce-__NONCE__';">
<title>Memory</title>
<style nonce="__NONCE__">
  :root { color-scheme: light dark; }
  body { margin: 0; padding: 28px 24px 96px; font-family: var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-editor-background); }
  main { max-width: 760px; margin: 0 auto; }
  h1 { margin: 0 0 6px; font-size: 1.45em; font-weight: 600; letter-spacing: -0.01em; }
  .lede { margin: 0 0 24px; color: var(--vscode-descriptionForeground); line-height: 1.45; }
  section { margin: 0 0 24px; }
  h2 { margin: 0 0 10px; font-size: 0.95em; font-weight: 600; }
  .choices { display: grid; gap: 8px; }
  .choice { display: grid; grid-template-columns: 18px 1fr; gap: 10px; padding: 12px 13px; border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); border-radius: 6px; cursor: pointer; background: var(--vscode-editor-background); }
  .choice:hover { background: var(--vscode-list-hoverBackground); }
  .choice:has(input:checked) { border-color: var(--vscode-focusBorder); background: var(--vscode-list-inactiveSelectionBackground); }
  .choice input { margin: 3px 0 0; accent-color: var(--vscode-focusBorder); }
  .choice strong { display: block; font-weight: 600; margin-bottom: 2px; }
  .choice small { display: block; color: var(--vscode-descriptionForeground); line-height: 1.4; }
  .recommended { display: inline-block; margin-left: 7px; padding: 1px 6px; border-radius: 999px; font-size: 0.72em; font-weight: 600; color: var(--vscode-badge-foreground); background: var(--vscode-badge-background); vertical-align: 1px; }
  .warning { color: var(--vscode-editorWarning-foreground); }
  details { margin-top: 10px; color: var(--vscode-descriptionForeground); }
  summary { cursor: pointer; font-weight: 500; }
  details .choices { margin-top: 10px; }
  .automation { display: grid; gap: 2px; }
  .switch { display: flex; gap: 9px; align-items: flex-start; padding: 9px 0; }
  .switch input { margin: 3px 0 0; accent-color: var(--vscode-focusBorder); }
  .switch small { display: block; color: var(--vscode-descriptionForeground); margin-top: 2px; }
  .switch.inherit { margin-bottom: 8px; padding-bottom: 12px; border-bottom: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); }
  .summary { margin-top: 24px; padding: 11px 13px; border-radius: 6px; background: var(--vscode-textBlockQuote-background); color: var(--vscode-descriptionForeground); font-size: 0.92em; }
  footer { position: fixed; left: 0; right: 0; bottom: 0; display: flex; align-items: center; gap: 10px; padding: 13px 24px; border-top: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); background: var(--vscode-editor-background); }
  .footer-inner { width: 100%; max-width: 760px; margin: 0 auto; display: flex; align-items: center; gap: 10px; }
  .status { flex: 1; min-height: 1.2em; color: var(--vscode-descriptionForeground); font-size: 0.9em; }
  button { border: 1px solid transparent; border-radius: 3px; padding: 6px 14px; cursor: pointer; font: inherit; background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  button:hover { background: var(--vscode-button-hoverBackground); }
  button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
  button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
  button:disabled { opacity: 0.55; cursor: default; }
  .hidden { display: none; }
</style>
</head>
<body>
<main>
  <h1>Memory for this workspace</h1>
  <p class="lede">Choose how Linewise should remember useful context. You can change this later from the Memory panel.</p>

  <section>
    <h2>Storage</h2>
    <div class="choices">
      <label class="choice"><input type="radio" name="policy" value="project"><span><strong>Project only <span class="recommended">Recommended</span></strong><small>Keep memories attached to this workspace.</small></span></label>
      <label class="choice"><input type="radio" name="policy" value="inherit"><span><strong>Use OMP settings</strong><small>Follow your global OMP memory configuration.</small></span></label>
      <label class="choice"><input type="radio" name="policy" value="profile-shared"><span><strong>Shared across this OMP profile</strong><small class="warning">Memories can be recalled by other workspaces using this profile.</small></span></label>
      <label class="choice"><input type="radio" name="policy" value="off"><span><strong>Off</strong><small>Disable memory for this workspace.</small></span></label>
    </div>
    <details id="advanced">
      <summary>Advanced storage options</summary>
      <div class="choices">
        <label class="choice"><input type="radio" name="policy" value="project-shared"><span><strong>Project + shared reference library</strong><small>Keep project memories local, but recall tagged shared standards.</small></span></label>
        <label class="choice"><input type="radio" name="policy" value="local-files"><span><strong>Local files</strong><small class="warning">File-backed memory is shared across this OMP profile, not isolated per workspace.</small></span></label>
      </div>
    </details>
  </section>

  <section>
    <h2>Automation</h2>
    <div class="automation">
      <label class="switch inherit"><input type="checkbox" id="auto-inherit"><span><strong>Use OMP's automation settings</strong><small>Leave recall and retain behavior to OMP.</small></span></label>
      <label class="switch" data-auto="on"><input type="checkbox" id="auto-recall"><span><strong>Recall relevant memories automatically</strong><small>Bring useful memories into the conversation when relevant.</small></span></label>
      <label class="switch" data-auto="on"><input type="checkbox" id="auto-retain"><span><strong>Save useful memories automatically</strong><small>Remember durable facts from your conversations. Automatic saves bypass the per-write approval card; manual memory writes still prompt unless YOLO is active.</small></span></label>
    </div>
  </section>

  <div class="summary" id="effective"></div>
</main>
<footer>
  <div class="footer-inner">
    <span class="status" id="status" role="status"></span>
    <button class="secondary hidden" id="open-memories" type="button">Open memories</button>
    <button class="secondary" id="cancel" type="button">Cancel</button>
    <button id="apply" type="button">Set up memory</button>
  </div>
</footer>
<script nonce="__NONCE__">
  const vscode = acquireVsCodeApi();
  const radios = [...document.querySelectorAll('input[name="policy"]')];
  const inherit = document.getElementById('auto-inherit');
  const recall = document.getElementById('auto-recall');
  const retain = document.getElementById('auto-retain');
  const status = document.getElementById('status');
  const apply = document.getElementById('apply');
  const openMemories = document.getElementById('open-memories');
  const rows = [...document.querySelectorAll('[data-auto]')];

  function syncAutomation() {
    for (const row of rows) {
      row.style.opacity = inherit.checked ? '0.55' : '1';
      row.querySelector('input').disabled = inherit.checked;
    }
  }

  function render(state) {
    for (const radio of radios) radio.checked = radio.value === state.policy;
    inherit.checked = state.autoRecall === 'inherit' && state.autoRetain === 'inherit';
    recall.checked = state.autoRecall !== false;
    retain.checked = state.autoRetain !== false;
    document.getElementById('effective').textContent = state.effective;
    apply.textContent = state.policy === 'inherit' ? 'Use OMP settings' : 'Save settings';
    syncAutomation();
  }

  inherit.addEventListener('change', syncAutomation);
  document.getElementById('cancel').addEventListener('click', () => vscode.postMessage({ type: 'cancel' }));
  openMemories.addEventListener('click', () => vscode.postMessage({ type: 'openMemories' }));
  apply.addEventListener('click', () => {
    const policy = radios.find((radio) => radio.checked)?.value;
    if (!policy) return;
    apply.disabled = true;
    status.textContent = 'Saving memory settings…';
    vscode.postMessage({
      type: 'apply',
      policy,
      autoRecall: inherit.checked ? 'inherit' : recall.checked,
      autoRetain: inherit.checked ? 'inherit' : retain.checked,
    });
  });

  window.addEventListener('message', (event) => {
    const message = event.data;
    if (message?.type === 'state') {
      render(message.state);
      apply.disabled = false;
      status.textContent = '';
      openMemories.classList.add('hidden');
      return;
    }
    if (message?.type === 'saved') {
      render(message.state);
      apply.disabled = false;
      status.textContent = message.message;
      openMemories.classList.toggle(
        'hidden',
        !(message.state.connected && message.state.available),
      );
      return;
    }
    if (message?.type === 'cancelled') {
      apply.disabled = false;
      status.textContent = message.message;
      return;
    }
    if (message?.type === 'error') {
      apply.disabled = false;
      status.textContent = message.message;
    }
  });

  vscode.postMessage({ type: 'ready' });
</script>
</body>
</html>`;

function memorySettingsHtml(nonce: string): string {
  return memorySettingsHtmlTemplate.replaceAll('__NONCE__', nonce);
}
