import { CompactionThresholdState, type CompactionConfiguration } from './compaction-settings.js';
import { ContextLimitControl } from './context-limit-host.js';

interface ContextLimitActions {
  connected(): boolean;
  available(): boolean;
  idle(kind: 'config', action: () => Promise<void>): Promise<void>;
  reconnect(): Promise<void>;
}

interface ContextLimitSettings extends CompactionConfiguration {
  persist(value: number): Promise<void>;
}

export class ContextLimitView {
  readonly threshold = new CompactionThresholdState();
  private readonly control = new ContextLimitControl();

  constructor(
    private readonly actions: ContextLimitActions,
    private readonly root: () => string,
    private readonly log: { appendLine(value: string): void },
    private readonly settings: ContextLimitSettings,
  ) {}

  begin(): number | undefined {
    return this.threshold.read(this.settings);
  }

  presentation() {
    return this.control.presentation(this.threshold.value, this.actions.connected());
  }

  change(tokens: number): Promise<void> {
    return this.control.change(tokens, {
      connected: this.actions.connected,
      available: this.actions.available,
      idle: this.actions.idle,
      reconnect: this.actions.reconnect,
      persist: this.settings.persist,
    });
  }

  refresh(
    executable: string,
    run: Parameters<ContextLimitControl['refresh']>[1],
    model: string | undefined,
  ): Promise<void> {
    return this.control.refresh(executable, run, this.root, model, this.log);
  }
}
