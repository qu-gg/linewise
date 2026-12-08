import * as vscode from 'vscode';
import type { MemorySettings } from './memory-policy.js';

export function workspaceMemorySettings(): MemorySettings {
  const config = vscode.workspace.getConfiguration('omp.memory');
  return {
    policy: config.get<string>('policy', 'inherit'),
    autoRecall: config.get<boolean | string>('autoRecall', 'inherit'),
    autoRetain: config.get<boolean | string>('autoRetain', 'inherit'),
  };
}
