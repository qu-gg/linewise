import { safeError } from './acp.js';
import { NativeBudgetError } from './storage-files.js';

export interface NativeBudgetActions {
  choose(): PromiseLike<string | undefined>;
  compact(): PromiseLike<void>;
  exportSession(): PromiseLike<void>;
  newSession(): PromiseLike<void>;
  log(line: string): void;
}

/** One actionable notice per controller after a 32 MB native-session refusal. */
export class NativeBudgetNotice {
  private offered = false;

  async run<Result>(action: () => Promise<Result>, actions: NativeBudgetActions): Promise<Result> {
    try {
      return await action();
    } catch (error) {
      if (error instanceof NativeBudgetError) this.offer(actions);
      throw error;
    }
  }

  private offer(actions: NativeBudgetActions): void {
    if (this.offered) return;
    this.offered = true;
    void Promise.resolve().then(async () => {
      try {
        const choice = await actions.choose();
        if (choice === 'Compact Conversation') await actions.compact();
        if (choice === 'Export Session') await actions.exportSession();
        if (choice === 'New Session') await actions.newSession();
      } catch (error) {
        actions.log(safeError(error));
      } finally {
        this.offered = false;
      }
    });
  }
}
