export interface DictationMessage {
  v: 1;
  type: 'dictation';
  text: string;
  sessionId: string;
}

export function deliverDictation(
  owner: string,
  text: string,
  currentOwner: string,
  post: (message: DictationMessage) => void,
): void {
  if (owner !== currentOwner) return;
  post({ v: 1, type: 'dictation', text, sessionId: owner });
}

export function reportDictationError(
  error: Error,
  log: (line: string) => void,
  perform: (action: () => Promise<void>) => void,
): void {
  log(`Local dictation failed: ${error.message}`);
  void perform(async () => {
    throw error;
  });
}
