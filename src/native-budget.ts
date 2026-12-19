import { safeError } from './acp.js';

export const CONTINUE_IN_NEW_SESSION = 'Continue in New Session';
export const EXPORT_SESSION = 'Export Session';
export const NEW_SESSION = 'New Session';

export interface NativeBudgetActions {
  choose(): PromiseLike<string | undefined>;
  continueSession(): PromiseLike<void>;
  exportSession(): PromiseLike<void>;
  newSession(): PromiseLike<void>;
  restoreDraft(): void | PromiseLike<void>;
  log(line: string): void;
}

/** One actionable notice per controller after a native-session budget refusal. */
export class NativeBudgetNotice {
  private offered = false;

  offer(actions: NativeBudgetActions): void {
    if (this.offered) return;
    this.offered = true;
    void Promise.resolve().then(async () => {
      try {
        const choice = await actions.choose();
        if (choice === CONTINUE_IN_NEW_SESSION) await actions.continueSession();
        else if (choice === EXPORT_SESSION) {
          try {
            await actions.exportSession();
          } finally {
            await actions.restoreDraft();
          }
        } else if (choice === NEW_SESSION) {
          await actions.restoreDraft();
          await actions.newSession();
        } else {
          await actions.restoreDraft();
        }
      } catch (error) {
        actions.log(safeError(error));
      } finally {
        this.offered = false;
      }
    });
  }
}
