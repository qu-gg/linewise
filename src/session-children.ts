import type { ChildEntry } from './child-registry.js';
import type { SavedSession, Turn } from './state.js';

export function setTurnChildren(
  turnId: string,
  children: ChildEntry[],
  current: Turn | undefined,
  session: SavedSession | undefined,
  publish: () => void,
): void {
  const turn = current?.id === turnId ? current : session?.turns.find((item) => item.id === turnId);
  if (!turn) return;
  turn.children = children;
  publish();
}
