import * as vscode from 'vscode';
import { safeError } from './acp.js';
import type { MemoryFile, MemoryItem, MemoryMutation, MemoryStatus } from './memory-protocol.js';
import { MemoryPanel, type MemoryPanelContent } from './memory-panel.js';

export interface MemoryIdentity {
  owner: string;
  sessionId?: string;
  backend?: string;
  available: boolean;
  connected: boolean;
}

export interface MemoryControl {
  identity(): MemoryIdentity;
  status(): Promise<MemoryStatus>;
  search(query: string): Promise<MemoryItem[]>;
  inspect(id: string): Promise<MemoryItem>;
  files(): Promise<MemoryFile[]>;
  forget(id: string): Promise<MemoryMutation>;
  invalidate(id: string, replacementId?: string): Promise<MemoryMutation>;
  clear(): Promise<void>;
}

interface ItemPick extends vscode.QuickPickItem {
  item: MemoryItem;
}

interface FilePick extends vscode.QuickPickItem {
  file: MemoryFile;
}

type Current = { kind: 'item'; item: MemoryItem } | { kind: 'file'; file: MemoryFile };

function preview(value: string, limit = 300): string {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function firstLine(value: string): string {
  const line = value.split('\n').find((candidate) => candidate.trim()) ?? 'Memory';
  return preview(line, 80);
}

function itemPick(item: MemoryItem): ItemPick {
  const details = [item.store, item.bank].filter(Boolean).join(' · ');
  return {
    label: firstLine(item.content),
    description: [item.source, item.timestamp].filter(Boolean).join(' · '),
    detail: details ? `${details} — ${preview(item.content)}` : preview(item.content),
    item,
  };
}

function itemMetadata(item: MemoryItem): Array<[string, string]> {
  return [
    ['ID', item.id],
    ['Bank', item.bank ?? '—'],
    ['Store', item.store ?? '—'],
    ['Source', item.source ?? '—'],
    ['Session', item.sessionId ?? '—'],
    ['Timestamp', item.timestamp ?? '—'],
    ['Importance', item.importance === undefined ? '—' : String(item.importance)],
    ['Veracity', item.veracity ?? '—'],
  ];
}

function itemContent(item: MemoryItem): MemoryPanelContent {
  return {
    title: firstLine(item.content),
    subtitle: `Untrusted ${item.store ?? 'memory'} row · ${item.bank ?? 'active bank'}`,
    metadata: itemMetadata(item),
    content: item.content,
    actions: [
      { id: 'configure', label: 'Configure Memory…' },
      { id: 'forget', label: 'Forget…', destructive: true },
      { id: 'invalidate', label: 'Invalidate…' },
      { id: 'invalidate-replacement', label: 'Invalidate with replacement…' },
      { id: 'clear', label: 'Clear Active Memory…', destructive: true },
    ],
  };
}

function fileContent(file: MemoryFile): MemoryPanelContent {
  return {
    title: file.name,
    subtitle: 'File-backed local memory artifact',
    metadata: [
      ['File', file.name],
      ['Bytes', String(file.bytes)],
    ],
    content: file.content,
    actions: [
      { id: 'configure', label: 'Configure Memory…' },
      { id: 'clear', label: 'Clear Active Memory…', destructive: true },
    ],
  };
}

export class MemoryInspector {
  private panel: MemoryPanel | undefined;
  private current: Current | undefined;
  private identity: MemoryIdentity | undefined;
  private running = false;

  constructor(private readonly control: MemoryControl) {}

  show = async (): Promise<void> => {
    const identity = this.control.identity();
    if (!identity.connected || !identity.sessionId) {
      await vscode.window.showInformationMessage(
        'Linewise memory: start a session before inspecting memory.',
      );
      return;
    }
    if (!identity.available || identity.backend === 'off') {
      const configure = await vscode.window.showInformationMessage(
        'Linewise memory is off or unavailable for this session.',
        'Configure Memory',
      );
      if (configure === 'Configure Memory')
        await vscode.commands.executeCommand('omp.configureMemory');
      return;
    }
    this.identity = identity;
    const status = await this.control.status();
    if (!status.active) {
      const configure = await vscode.window.showInformationMessage(
        status.message ?? 'Memory is off or unavailable for this session.',
        'Configure Memory',
      );
      if (configure === 'Configure Memory')
        await vscode.commands.executeCommand('omp.configureMemory');
      return;
    }
    if (status.searchable) return this.search();
    return this.local();
  };

  revalidate(): void {
    if (!this.panel) return;
    const identity = this.control.identity();
    if (
      !identity.connected ||
      !identity.available ||
      !identity.sessionId ||
      identity.sessionId !== this.identity?.sessionId ||
      identity.owner !== this.identity.owner
    )
      this.dispose();
  }

  dispose(): void {
    const panel = this.panel;
    this.panel = undefined;
    this.current = undefined;
    this.identity = undefined;
    panel?.dispose();
  }

  private async search(): Promise<void> {
    const query = await vscode.window.showInputBox({
      prompt: 'Search the active project and session memory',
      placeHolder: 'What should Linewise remember?',
      ignoreFocusOut: true,
    });
    const text = query?.trim();
    if (!text) return;
    const items = await this.control.search(text);
    if (!items.length) {
      await vscode.window.showInformationMessage('No memories matched that query.');
      return;
    }
    const pick = await vscode.window.showQuickPick(items.map(itemPick), {
      title: 'Linewise Memory',
      placeHolder: 'Select a memory to inspect its full row',
      matchOnDescription: true,
      matchOnDetail: true,
    });
    if (!pick) return;
    const full = await this.control.inspect(pick.item.id);
    this.open({ kind: 'item', item: full }, itemContent(full));
  }

  private async local(): Promise<void> {
    const files = await this.control.files();
    if (!files.length) {
      await vscode.window.showInformationMessage('No local memory artifacts exist yet.');
      return;
    }
    const picks: FilePick[] = files.map((file) => ({
      label: file.name,
      description: `${file.bytes} bytes`,
      detail: preview(file.content),
      file,
    }));
    const pick = await vscode.window.showQuickPick(picks, {
      title: 'Linewise Local Memory',
      placeHolder: 'Select a file-backed memory artifact',
      matchOnDetail: true,
    });
    if (!pick) return;
    this.open({ kind: 'file', file: pick.file }, fileContent(pick.file));
  }

  private open(current: Current, content: MemoryPanelContent): void {
    this.current = current;
    if (!this.panel) {
      this.panel = new MemoryPanel(
        (action) => void this.act(action),
        () => {
          this.panel = undefined;
          this.current = undefined;
        },
      );
    }
    this.panel.show(content);
  }

  private async act(action: string): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      if (action === 'configure')
        return await vscode.commands.executeCommand('omp.configureMemory');
      if (action === 'clear') return await this.clear();
      const current = this.current;
      if (current?.kind !== 'item') return;
      if (action === 'forget') return await this.forget(current.item);
      if (action === 'invalidate') return await this.invalidate(current.item);
      if (action === 'invalidate-replacement')
        return await this.invalidateWithReplacement(current.item);
    } catch (error) {
      await vscode.window.showErrorMessage(safeError(error));
    } finally {
      this.running = false;
    }
  }

  private async confirm(message: string, label: string): Promise<boolean> {
    return (await vscode.window.showWarningMessage(message, { modal: true }, label)) === label;
  }

  private async forget(item: MemoryItem): Promise<void> {
    if (
      !(await this.confirm(
        `Forget memory ${item.id} permanently? This cannot be undone.`,
        'Forget',
      ))
    )
      return;
    await this.control.forget(item.id);
    this.note('Memory forgotten.');
  }

  private async invalidate(item: MemoryItem): Promise<void> {
    if (
      !(await this.confirm(
        `Invalidate memory ${item.id}? It stays stored but is excluded from recall.`,
        'Invalidate',
      ))
    )
      return;
    await this.control.invalidate(item.id);
    this.note('Memory invalidated.');
  }

  private async invalidateWithReplacement(item: MemoryItem): Promise<void> {
    const replacement = await vscode.window.showInputBox({
      prompt: 'Replacement memory id (optional)',
      placeHolder: 'Leave empty to invalidate without a replacement',
      ignoreFocusOut: true,
    });
    if (replacement === undefined) return;
    if (!(await this.confirm(`Invalidate memory ${item.id}?`, 'Invalidate'))) return;
    await this.control.invalidate(item.id, replacement.trim() || undefined);
    this.note('Memory invalidated.');
  }

  private async clear(): Promise<void> {
    const status = await this.control.status();
    const scope = status.scope ? ` (${status.scope})` : '';
    if (
      !(await this.confirm(
        `Clear all ${status.backend} memory${scope} for the active project? This permanently deletes the active scoped memory and cannot be undone.`,
        'Clear Memory',
      ))
    )
      return;
    await this.control.clear();
    this.note('Memory cleared.');
  }

  private note(message: string): void {
    void vscode.window.showInformationMessage(`Linewise memory: ${message}`);
    this.dispose();
  }
}
