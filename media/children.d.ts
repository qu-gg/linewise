export type ChildStatus = 'running' | 'completed' | 'failed' | 'stopped';

export interface ChildTranscript {
  kind: 'text' | 'tool';
  text: string;
  name?: string;
  status?: ChildStatus;
}

export interface ChildEntry {
  id: string;
  agent?: string;
  name?: string;
  depth?: number;
  status: ChildStatus;
  transcript: ChildTranscript[];
}

export function childrenPanel(
  current: { id: string; children?: ChildEntry[] },
  ui: { escape(value: unknown): string; expanded: Record<string, boolean> },
): string;
