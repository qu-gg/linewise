import * as vscode from 'vscode';
import { MEMORY_POLICIES, type MemoryPolicy } from './memory-policy.js';
import type { MemoryPresentation } from './memory-status.js';

interface PolicyPick extends vscode.QuickPickItem {
  value: MemoryPolicy;
}

interface AutoPick extends vscode.QuickPickItem {
  value: 'inherit' | 'on' | 'off';
}

export interface MemoryConfigHost {
  presentation(): MemoryPresentation | undefined;
  connected(): boolean;
  reconnect(): Promise<void>;
}

const policyUi: Record<
  MemoryPolicy,
  { label: string; description: string; detail: string; warning?: string }
> = {
  inherit: {
    label: 'Inherit OMP configuration',
    description: 'No workspace override',
    detail: 'Use OMP memory.backend and mnemopi.* values.',
  },
  off: {
    label: 'Off',
    description: 'True disabled state',
    detail: 'No memory backend and no memory tools for new sessions.',
  },
  project: {
    label: 'Project',
    description: 'Mnemopi · per-project',
    detail: 'Isolated project bank. No global reads and no global writes.',
  },
  'project-shared': {
    label: 'Project + shared reading',
    description: 'Mnemopi · per-project-tagged',
    detail: 'Project-local writes with tagged global recall. Shared standards are read-only.',
  },
  'profile-shared': {
    label: 'Profile shared',
    description: 'Mnemopi · global',
    detail: 'One shared Mnemopi bank across the active OMP profile.',
  },
  'local-files': {
    label: 'Local files',
    description: 'Local backend · not workspace-isolated',
    detail: 'File-backed OMP memory shared across the active OMP profile.',
    warning: 'Local files are shared across this OMP profile, not isolated per workspace.',
  },
};

const policyOrder: MemoryPolicy[] = [
  'inherit',
  'off',
  'project',
  'project-shared',
  'profile-shared',
  'local-files',
];

function policyOf(value: unknown): MemoryPolicy {
  return MEMORY_POLICIES.includes(value as MemoryPolicy) ? (value as MemoryPolicy) : 'inherit';
}

function autoOf(value: unknown): 'inherit' | true | false {
  if (value === true || value === false) return value;
  return 'inherit';
}

function autoLabel(value: 'inherit' | true | false): string {
  return value === 'inherit' ? 'inherit' : value ? 'on' : 'off';
}

function applyDetail(
  policy: MemoryPolicy,
  autoRecall: 'inherit' | true | false,
  autoRetain: 'inherit' | true | false,
  presentation: MemoryPresentation | undefined,
): string {
  const ui = policyUi[policy];
  const mnemopi =
    ['project', 'project-shared', 'profile-shared'].includes(policy) ||
    (policy === 'inherit' && presentation?.effective === 'mnemopi');
  const automaticRetain =
    mnemopi &&
    (autoRetain === true || (autoRetain === 'inherit' && presentation?.autoRetain === true));
  return [
    `${ui.label}: ${ui.detail}`,
    ...(ui.warning ? [ui.warning] : []),
    `Auto-recall: ${autoLabel(autoRecall)}. Auto-retain: ${autoLabel(autoRetain)}.`,
    ...(automaticRetain
      ? [
          'Automatic retain writes completed-turn summaries without a per-write approval card. Manual retain and memory_edit calls still prompt, and Skip writes nothing.',
        ]
      : []),
    'This applies to new or reconnected sessions and does not rewrite OMP user/global configuration.',
  ].join('\n\n');
}

export class MemoryConfigurator {
  constructor(private readonly host: MemoryConfigHost) {}

  show = async (): Promise<void> => {
    if (!vscode.workspace.workspaceFolders?.length) {
      await vscode.window.showWarningMessage(
        'Open a workspace folder before configuring Linewise memory.',
      );
      return;
    }
    const config = vscode.workspace.getConfiguration('omp.memory');
    const policy = await this.initialPolicy(config);
    if (!policy) return;
    const autoRecall = await this.pickAuto(config, 'autoRecall', 'Automatic recall');
    if (autoRecall === undefined) return;
    const autoRetain = await this.pickAuto(config, 'autoRetain', 'Automatic retain');
    if (autoRetain === undefined) return;
    await this.apply(config, policy, autoRecall, autoRetain);
  };

  private async initialPolicy(
    config: vscode.WorkspaceConfiguration,
  ): Promise<MemoryPolicy | undefined> {
    const inspected = config.inspect('policy');
    const explicit =
      inspected?.workspaceValue !== undefined || inspected?.globalValue !== undefined;
    if (explicit) return this.pickPolicy(policyOf(config.get('policy', 'inherit')));
    const enable = await vscode.window.showInformationMessage(
      'Enable memory for this workspace?',
      {
        modal: true,
        detail:
          'Project uses an isolated Mnemopi bank. Choose “Use OMP Configuration” to preserve OMP memory settings without a workspace override, or Off to disable memory.',
      },
      'Enable Project',
      'Use OMP Configuration',
      'Off',
    );
    if (!enable) return undefined;
    if (enable === 'Enable Project') return 'project';
    await config.update(
      'policy',
      enable === 'Off' ? 'off' : 'inherit',
      vscode.ConfigurationTarget.Workspace,
    );
    await vscode.window.showInformationMessage(
      enable === 'Off'
        ? 'Linewise memory is off for new sessions.'
        : 'Linewise memory will inherit OMP configuration.',
    );
    return undefined;
  }

  private async apply(
    config: vscode.WorkspaceConfiguration,
    policy: MemoryPolicy,
    autoRecall: 'inherit' | true | false,
    autoRetain: 'inherit' | true | false,
  ): Promise<void> {
    const detail = applyDetail(policy, autoRecall, autoRetain, this.host.presentation());
    const connected = this.host.connected();
    const choices = connected ? ['Apply and reconnect', 'Apply for new sessions'] : ['Apply'];
    const apply = await vscode.window.showWarningMessage(
      'Apply Linewise memory policy?',
      { modal: true, detail },
      ...choices,
    );
    if (!apply) return;
    await config.update('policy', policy, vscode.ConfigurationTarget.Workspace);
    await config.update('autoRecall', autoRecall, vscode.ConfigurationTarget.Workspace);
    await config.update('autoRetain', autoRetain, vscode.ConfigurationTarget.Workspace);
    if (apply === 'Apply and reconnect' && connected) await this.host.reconnect();
    await vscode.window.showInformationMessage(
      apply === 'Apply and reconnect'
        ? 'Linewise memory policy applied and the session reconnected.'
        : 'Linewise memory policy saved for new or reconnected sessions.',
    );
  }

  private async pickPolicy(current: MemoryPolicy): Promise<MemoryPolicy | undefined> {
    const presentation = this.host.presentation();
    const effective = presentation
      ? `Effective: ${presentation.effective} from ${presentation.source}.`
      : 'Connect a session to see the effective backend.';
    const picks: PolicyPick[] = policyOrder.map((value) => ({
      value,
      label: policyUi[value].label,
      description:
        value === current
          ? `Current · ${policyUi[value].description}`
          : policyUi[value].description,
      detail: policyUi[value].detail,
    }));
    const picked = await vscode.window.showQuickPick(picks, {
      title: `Linewise Memory Policy — ${effective}`,
      placeHolder: `Workspace policy (${policyUi[current].label})`,
      matchOnDescription: true,
      matchOnDetail: true,
      ignoreFocusOut: true,
    });
    return picked?.value;
  }

  private async pickAuto(
    config: vscode.WorkspaceConfiguration,
    key: 'autoRecall' | 'autoRetain',
    title: string,
  ): Promise<'inherit' | true | false | undefined> {
    const current = autoOf(config.get(key, 'inherit'));
    const picks: AutoPick[] = [
      { value: 'inherit', label: 'Inherit OMP setting', description: 'No workspace override' },
      {
        value: 'on',
        label: 'On',
        description:
          key === 'autoRetain'
            ? 'Enable; automatic writes bypass per-write approval cards'
            : 'Enable for Mnemopi-backed sessions',
      },
      { value: 'off', label: 'Off', description: 'Disable for Mnemopi-backed sessions' },
    ];
    const picked = await vscode.window.showQuickPick(picks, {
      title: `Linewise Memory — ${title}`,
      placeHolder: `Current: ${autoLabel(current)}`,
      ignoreFocusOut: true,
    });
    if (!picked) return undefined;
    return picked.value === 'inherit' ? 'inherit' : picked.value === 'on';
  }
}
