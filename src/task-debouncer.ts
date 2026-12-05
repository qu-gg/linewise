export class TaskDebouncer {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private queued = false;

  constructor(
    private readonly task: () => Promise<void>,
    private readonly delayMs = 150,
    private readonly onError: (error: unknown) => void = () => {},
  ) {}

  schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.run().catch(this.onError);
    }, this.delayMs);
  }

  async run(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (this.running) {
      this.queued = true;
      return;
    }
    this.running = true;
    try {
      await this.task();
    } finally {
      this.running = false;
      if (this.queued) {
        this.queued = false;
        this.schedule();
      }
    }
  }
}
