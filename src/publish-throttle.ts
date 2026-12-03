/** Coalesces work to at most one run per interval while preserving an immediate flush. */
export class PublishThrottle {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastAt = 0;

  constructor(
    private readonly run: () => void,
    private readonly interval = 50,
  ) {}

  schedule(): void {
    if (this.timer !== undefined) return;
    const delay = Math.max(0, this.interval - (Date.now() - this.lastAt));
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.now();
    }, delay);
  }

  now(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.lastAt = Date.now();
    this.run();
  }

  dispose(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }
}
