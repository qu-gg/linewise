import * as vscode from 'vscode';
import { MEMORY_POLICIES, type MemoryPolicy } from './memory-policy.js';
import type { MemoryPresentation } from './memory-status.js';
import {
  MemorySettingsPanel,
  type MemoryAuto,
  type MemorySettingsPanelState,
  type MemorySettingsSelection,
} from './memory-settings-panel.js';

export interface MemoryConfigHost {
  presentation(): MemoryPresentation | undefined;
  connected(): boolean;
  reconnect(): Promise<void>;
  dismissed?(): boolean;
  dismiss?(): Promise<void>;
}

const policyLabels: Record<MemoryPolicy, string> = {
  inherit: 'OMP settings',
  off: 'Off',
  project: 'Project only',
  'project-shared': 'Project + shared reference library',
  'profile-shared': 'Shared across this OMP profile',
  'local-files': 'Local files',
};

function policyOf(value: unknown): MemoryPolicy {
  return MEMORY_POLICIES.includes(value as MemoryPolicy) ? (value as MemoryPolicy) : 'inherit';
}

function autoOf(value: unknown): MemoryAuto {
  if (value === true || value === false) return value;
  return 'inherit';
}

function automations(settings: { autoRecall?: unknown; autoRetain?: unknown }) {
  return {
    autoRecall: autoOf(settings.autoRecall),
    autoRetain: autoOf(settings.autoRetain),
  };
}

function effectiveText(presentation: MemoryPresentation | undefined): string {
  if (!presentation) return 'No active session. These settings apply to the next connection.';
  const state =
    presentation.effective === 'off'
      ? 'off'
      : presentation.available
        ? presentation.effective
        : 'Unavailable';
  const parts = [`Effective: ${state}`, `source: ${presentation.source}`];
  if (presentation.scope) parts.push(`scope: ${presentation.scope}`);
  if (presentation.autoRecall !== undefined)
    parts.push(`recall: ${presentation.autoRecall ? 'on' : 'off'}`);
  if (presentation.autoRetain !== undefined)
    parts.push(`retain: ${presentation.autoRetain ? 'on' : 'off'}`);
  return parts.join(' · ');
}

export class MemoryConfigurator {
  private readonly panel: MemorySettingsPanel;

  constructor(private readonly host: MemoryConfigHost) {
    this.panel = new MemorySettingsPanel(
      (selection) => this.apply(selection),
      () => this.panel.dispose(),
      async () => {
        this.panel.dispose();
        await vscode.commands.executeCommand('omp.showMemories');
      },
    );
  }

  show = async (): Promise<void> => {
    if (!vscode.workspace.workspaceFolders?.length) {
      await vscode.window.showWarningMessage(
        'Open a workspace folder before configuring Linewise memory.',
      );
      return;
    }
    this.panel.show(this.state());
  };

  offer = async (): Promise<void> => {
    if (!vscode.workspace.workspaceFolders?.length || this.host.dismissed?.() || this.configured())
      return;
    const picked = await vscode.window.showInformationMessage(
      'Linewise can remember useful context for this workspace.',
      'Set up memory',
      'Use OMP defaults',
      'Not now',
    );
    if (picked === 'Set up memory') return this.panel.show(this.state());
    if (picked === 'Use OMP defaults') return this.useOmpDefaults();
    if (picked === 'Not now') await this.host.dismiss?.();
  };

  private configured(): boolean {
    const inspected = vscode.workspace.getConfiguration('omp.memory').inspect('policy');
    return inspected?.workspaceValue !== undefined || inspected?.globalValue !== undefined;
  }

  private async useOmpDefaults(): Promise<void> {
    const config = vscode.workspace.getConfiguration('omp.memory');
    await config.update('policy', 'inherit', vscode.ConfigurationTarget.Workspace);
    await config.update('autoRecall', 'inherit', vscode.ConfigurationTarget.Workspace);
    await config.update('autoRetain', 'inherit', vscode.ConfigurationTarget.Workspace);
  }

  dispose(): void {
    this.panel.dispose();
  }

  private state(): MemorySettingsPanelState {
    const config = vscode.workspace.getConfiguration('omp.memory');
    const workspace = vscode.workspace.workspaceFolders?.[0]?.name ?? 'this workspace';
    const inspected = config.inspect('policy');
    const firstRun =
      inspected?.workspaceValue === undefined && inspected?.globalValue === undefined;
    const auto = firstRun
      ? { autoRecall: true as const, autoRetain: true as const }
      : automations({
          autoRecall: config.get('autoRecall', 'inherit'),
          autoRetain: config.get('autoRetain', 'inherit'),
        });
    return {
      workspace,
      policy: firstRun ? 'project' : policyOf(config.get('policy', 'inherit')),
      ...auto,
      effective: effectiveText(this.host.presentation()),
      connected: this.host.connected(),
      available: this.host.presentation()?.available === true,
    };
  }

  private async apply(
    picked: MemorySettingsSelection,
  ): Promise<{ state: MemorySettingsPanelState; message: string } | undefined> {
    if (!(await this.confirm(picked))) return undefined;
    await this.save(picked);
    const suffix = await this.reconnect();
    return {
      state: this.state(),
      message:
        picked.policy === 'off'
          ? 'Memory is off for new or reconnected sessions.'
          : `${policyLabels[picked.policy]} saved.${suffix}`,
    };
  }

  private async confirm(picked: MemorySettingsSelection): Promise<boolean> {
    if (!['off', 'project-shared', 'profile-shared', 'local-files'].includes(picked.policy))
      return true;
    const off = picked.policy === 'off';
    const label = off ? 'Turn off' : 'Use shared storage';
    const confirm = await vscode.window.showWarningMessage(
      off ? 'Turn off memory for this workspace?' : 'Use shared memory storage for this workspace?',
      {
        modal: true,
        detail: off
          ? 'New sessions will have no memory backend or memory tools.'
          : 'Memories may be visible to other workspaces using this OMP profile.',
      },
      label,
    );
    return confirm === label;
  }

  private async save(picked: MemorySettingsSelection): Promise<void> {
    const config = vscode.workspace.getConfiguration('omp.memory');
    await config.update('policy', picked.policy, vscode.ConfigurationTarget.Workspace);
    await config.update('autoRecall', picked.autoRecall, vscode.ConfigurationTarget.Workspace);
    await config.update('autoRetain', picked.autoRetain, vscode.ConfigurationTarget.Workspace);
  }

  private async reconnect(): Promise<string> {
    if (!this.host.connected()) return '';
    try {
      await this.host.reconnect();
      return '';
    } catch (error) {
      return ` Reconnect failed: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
}
