export type SnapshotBlock = Record<string, unknown> & {
  id?: string;
  kind?: string;
  text?: string;
};

export interface SnapshotTurn {
  id: string;
  revision?: number;
  status?: string;
  blocks?: SnapshotBlock[];
  blockPatches?: { index: number; block: SnapshotBlock }[];
  [key: string]: unknown;
}

export interface Snapshot {
  sessionId?: string;
  turnCount?: number;
  turns?: SnapshotTurn[];
  changes?: unknown;
}

export function blockKey(block: SnapshotBlock): string {
  const text = typeof block.text === 'string' ? block.text : '';
  return [
    block.id,
    block.kind,
    block.status,
    block.title,
    text.length,
    text.slice(-64),
    block.toolName,
    typeof block.input === 'string' ? block.input.length : 0,
    typeof block.command === 'string' ? block.command.length : 0,
    block.intent ?? '',
    block.location ? JSON.stringify(block.location) : '',
  ].join('|');
}

export function withoutAttachments(turn: SnapshotTurn): SnapshotTurn {
  const { attachment: _attachment, attachments: _attachments, ...rest } = turn;
  return rest;
}
