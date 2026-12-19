import * as vscode from 'vscode';
import { safeError } from './acp.js';
import {
  MemoryBrowserPanel,
  type MemoryBrowserDetail,
  type MemoryBrowserItem,
  type MemoryBrowserState,
} from './memory-browser-panel.js';
import type { MemoryFile, MemoryItem, MemoryMutation, MemoryStatus } from './memory-protocol.js';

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

function preview(value: string, limit = 300): string {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function firstLine(value: string): string {
  const line = value.split('\n').find((candidate) => candidate.trim()) ?? 'Memory';
  return preview(line, 80);
}

function itemPick(item: MemoryItem): MemoryBrowserItem {
  const details = [item.store, item.bank].filter(Boolean).join(' · ');
  return {
    id: item.id,
    label: firstLine(item.content),
    description: [item.source, item.timestamp].filter(Boolean).join(' · '),
    detail: details ? `${details} — ${preview(item.content)}` : preview(item.content),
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

function itemContent(item: MemoryItem): MemoryBrowserDetail {
  return {
    title: firstLine(item.content),
    subtitle: `Untrusted ${item.store ?? 'memory'} row · ${item.bank ?? 'active bank'}`,
    metadata: itemMetadata(item),
    content: item.content,
    actions: [
      { id: 'forget', label: 'Forget…', destructive: true },
      { id: 'invalidate', label: 'Invalidate…' },
      { id: 'invalidate-replacement', label: 'Invalidate with replacement…' },
      { id: 'clear', label: 'Clear Active Memory…', destructive: true },
    ],
  };
}

function fileContent(file: MemoryFile): MemoryBrowserDetail {
  return {
    title: file.name,
    subtitle: 'File-backed local memory artifact',
    metadata: [
      ['File', file.name],
      ['Bytes', String(file.bytes)],
    ],
    content: file.content,
    actions: [{ id: 'clear', label: 'Clear Active Memory…', destructive: true }],
  };
}

function statusText(status: MemoryStatus): string {
  const backend =
    status.backend === 'mnemopi'
      ? 'Mnemopi'
      : status.backend === 'local'
        ? 'Local'
        : status.backend;
  const parts = [backend];
  if (status.scope) parts.push(`scope: ${status.scope}`);
  if (status.workingCount !== undefined) parts.push(`${status.workingCount} working`);
  if (status.episodicCount !== undefined) parts.push(`${status.episodicCount} episodic`);
  return `Memory: ${parts.join(' · ')}`;
}

export class MemoryInspector {
  private panel: MemoryBrowserPanel | undefined;
  private identity: MemoryIdentity | undefined;
  private files: MemoryFile[] | undefined;
  private state: MemoryBrowserState | undefined;
  private current: MemoryItem | undefined;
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
    this.identity = identity;
    const status = await this.control.status();
    if (!status.active) {
      this.dispose();
      await vscode.commands.executeCommand('omp.configureMemory');
      return;
    }
    const state: MemoryBrowserState = {
      status: statusText(status),
      searchable: status.searchable,
      query: '',
      items: [],
      selectedId: undefined,
    };
    this.files = undefined;
    if (!status.searchable) {
      this.files = await this.control.files();
      state.items = this.files.map((file) => ({
        id: file.name,
        label: file.name,
        description: `${file.bytes} bytes`,
        detail: preview(file.content),
      }));
    }
    this.state = state;
    this.ensurePanel().show(state);
  };

  revalidate(): void {
    if (!this.panel) return;
    const identity = this.control.identity();
    if (
      !identity.connected ||
      !identity.available ||
      !identity.sessionId ||
      identity.sessionId !== this.identity?.sessionId ||
      identity.owner !== this.identity.owner ||
      identity.backend !== this.identity.backend
    )
      this.dispose();
  }

  dispose(): void {
    const panel = this.panel;
    this.panel = undefined;
    this.identity = undefined;
    this.files = undefined;
    this.state = undefined;
    this.current = undefined;
    panel?.dispose();
  }

  private ensurePanel(): MemoryBrowserPanel {
    if (!this.panel)
      this.panel = new MemoryBrowserPanel(
        (query) => this.search(query),
        (id) => this.select(id),
        (action) => this.act(action),
        async () => {
          this.dispose();
          await vscode.commands.executeCommand('omp.configureMemory');
        },
      );
    return this.panel;
  }

  private update(state: Partial<MemoryBrowserState>): void {
    if (!this.state) return;
    this.state = { ...this.state, ...state };
    this.panel?.update(this.state);
  }

  private async search(query: string): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      this.current = undefined;
      this.update({ query, busy: true, message: '' });
      const items = await this.control.search(query);
      this.update({
        busy: false,
        query,
        items: items.map(itemPick),
        detail: undefined,
        selectedId: undefined,
        message: items.length ? '' : 'No memories matched that query.',
      });
    } catch (error) {
      this.update({ busy: false, message: safeError(error) });
    } finally {
      this.running = false;
    }
  }

  private async select(id: string): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const file = this.files?.find((candidate) => candidate.name === id);
      if (file) {
        this.current = undefined;
        this.update({ detail: fileContent(file), selectedId: id, message: '' });
        return;
      }
      const full = await this.control.inspect(id);
      this.current = full;
      this.update({ detail: itemContent(full), selectedId: id, message: '' });
    } catch (error) {
      this.update({ message: safeError(error) });
    } finally {
      this.running = false;
    }
  }

  private async act(action: string): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      if (action === 'clear') return await this.clear();
      const item = this.currentItem();
      if (!item) return;
      if (action === 'forget') return await this.forget(item);
      if (action === 'invalidate') return await this.invalidate(item);
      if (action === 'invalidate-replacement') return await this.invalidateWithReplacement(item);
    } catch (error) {
      this.update({ message: safeError(error) });
    } finally {
      this.running = false;
    }
  }

  private currentItem(): MemoryItem | undefined {
    return this.current;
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
    this.note('Memory forgotten.', { removedId: item.id });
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
    this.note('Memory invalidated.', { removedId: item.id });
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
    this.note('Memory invalidated.', { removedId: item.id });
  }

  private async clear(): Promise<void> {
    const status = await this.control.status();
    const scope = status.scope ? ` (${status.scope})` : '';
    const target = status.scope === 'global' ? 'the shared profile' : 'the active project';
    if (
      !(await this.confirm(
        `Clear all ${status.backend} memory${scope} for ${target}? This permanently deletes the active scoped memory and cannot be undone.`,
        'Clear Memory',
      ))
    )
      return;
    await this.control.clear();
    this.files = undefined;
    this.note('Memory cleared.', { cleared: true });
  }

  private note(message: string, options: { removedId?: string; cleared?: boolean } = {}): void {
    this.current = undefined;
    this.update({
      detail: undefined,
      selectedId: undefined,
      ...(options.cleared
        ? { items: [] }
        : options.removedId
          ? { items: (this.state?.items ?? []).filter((item) => item.id !== options.removedId) }
          : {}),
      message,
    });
    void vscode.window.showInformationMessage(`Linewise memory: ${message}`);
  }
}
