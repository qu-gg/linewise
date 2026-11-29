import {
  ContextLimitState,
  contextLimitSetting,
  type ContextLimitPresentation,
} from './context-limit.js';

export interface ContextLimitActions {
  connected(): boolean;
  available(): boolean;
  idle(kind: 'config', action: () => Promise<void>): Promise<void>;
  reconnect(): Promise<void>;
  persist(value: number): Promise<void>;
}

export type ContextLimitRun = (
  command: string,
  args: string[],
  options: { cwd: string; timeout: number; maxBuffer: number },
) => Promise<{ stdout: string }>;

export interface ContextLimitLog {
  appendLine(value: string): void;
}

export class ContextLimitControl {
  private readonly state = new ContextLimitState();

  get contextWindow(): number | undefined {
    return this.state.contextWindow;
  }

  presentation(requested: unknown, connected: boolean): ContextLimitPresentation {
    return this.state.presentation(requested, connected);
  }

  async change(tokens: number, actions: ContextLimitActions): Promise<void> {
    if (!actions.connected()) throw new Error('Connect before changing the context limit.');
    if (!actions.available())
      throw new Error(
        'Wait for the current prompt or operation before changing the context limit.',
      );
    if (this.state.contextWindow === undefined)
      throw new Error('The selected model does not report a context window.');
    const value = contextLimitSetting(tokens);
    await actions.idle('config', () => actions.persist(value));
    try {
      await actions.reconnect();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Context limit saved, but reconnecting failed: ${detail}. Reconnect to apply it.`,
        { cause: error },
      );
    }
  }

  async refresh(
    executable: string,
    run: ContextLimitRun,
    cwd: () => string,
    model: string | undefined,
    log: ContextLimitLog,
  ): Promise<void> {
    if (!model) {
      this.state.clear();
      return;
    }
    try {
      const result = await run(executable, ['models', '--json'], {
        cwd: cwd(),
        timeout: 15_000,
        maxBuffer: 8 * 1024 * 1024,
      });
      this.state.read(result.stdout, model);
    } catch (error) {
      this.state.clear();
      const detail = error instanceof Error ? error.message : String(error);
      log.appendLine(`Context limit unavailable: ${detail}`);
    }
  }
}
