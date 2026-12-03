import { monitorEventLoopDelay } from 'node:perf_hooks';
import { z } from 'zod';

const MAX_SAMPLES = 256;

export const performanceSample = z
  .object({
    at: z.number().finite().nonnegative(),
    updateMs: z.number().finite().nonnegative(),
    snapshotMs: z.number().finite().nonnegative(),
    postBytes: z.number().int().nonnegative(),
    reviewMs: z.number().finite().nonnegative(),
    saveMs: z.number().finite().nonnegative(),
    queue: z.number().int().nonnegative(),
    eventLoopLagMs: z.number().finite().nonnegative(),
    frameMs: z.number().finite().nonnegative().optional(),
  })
  .strict();
export type PerformanceSample = z.infer<typeof performanceSample>;

export interface PerformanceMetrics {
  p50: number;
  p95: number;
  max: number;
}

export interface PerformanceSummary {
  samples: number;
  updateMs: PerformanceMetrics;
  snapshotMs: PerformanceMetrics;
  postBytes: PerformanceMetrics;
  reviewMs: PerformanceMetrics;
  saveMs: PerformanceMetrics;
  queue: PerformanceMetrics;
  eventLoopLagMs: PerformanceMetrics;
  frameMs: PerformanceMetrics;
}

function percentile(values: readonly number[], rank: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.floor((rank / 100) * sorted.length))]!;
}

function metric(values: readonly number[]): PerformanceMetrics {
  return {
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    max: values.length ? Math.max(...values) : 0,
  };
}

export class PerformanceDiagnostics {
  private readonly samples: PerformanceSample[] = [];
  private readonly monitor = monitorEventLoopDelay({ resolution: 20 });
  private monitoring = false;
  private updateMs = 0;
  private queue = 0;
  private reviewMs = 0;
  private saveMs = 0;

  constructor(
    private readonly enabled: () => boolean,
    private readonly write: (line: string) => void,
    private readonly limit = MAX_SAMPLES,
  ) {}

  active(): boolean {
    const active = this.enabled();
    if (active && !this.monitoring) {
      this.monitor.enable();
      this.monitoring = true;
    } else if (!active && this.monitoring) {
      this.monitor.disable();
      this.monitoring = false;
    }
    return active;
  }

  update(ms: number, queue: number): void {
    if (!this.active()) return;
    this.updateMs = Math.max(0, ms);
    this.queue = Math.max(0, Math.trunc(queue));
  }

  review(ms: number): void {
    if (this.active()) this.reviewMs = Math.max(0, ms);
  }

  save(ms: number): void {
    if (this.active()) this.saveMs = Math.max(0, ms);
  }

  record(snapshotMs: number, postBytes: number): void {
    if (!this.active()) return;
    const sample = performanceSample.parse({
      at: Date.now(),
      updateMs: this.updateMs,
      snapshotMs: Math.max(0, snapshotMs),
      postBytes: Math.max(0, Math.trunc(postBytes)),
      reviewMs: this.reviewMs,
      saveMs: this.saveMs,
      queue: this.queue,
      eventLoopLagMs: this.lag(),
    });
    this.samples.push(sample);
    if (this.samples.length > this.limit) this.samples.splice(0, this.samples.length - this.limit);
    this.write(JSON.stringify({ kind: 'perf', ...sample }));
  }

  frame(ms: number): void {
    if (!this.active()) return;
    const sample = this.samples.findLast((current) => current.frameMs === undefined);
    if (sample) sample.frameMs = Math.max(0, ms);
  }

  snapshot(): { samples: readonly PerformanceSample[]; summary: PerformanceSummary } {
    const values = (key: keyof PerformanceSample) =>
      this.samples
        .map((sample) => sample[key])
        .filter((value): value is number => typeof value === 'number');
    return {
      samples: [...this.samples],
      summary: {
        samples: this.samples.length,
        updateMs: metric(values('updateMs')),
        snapshotMs: metric(values('snapshotMs')),
        postBytes: metric(values('postBytes')),
        reviewMs: metric(values('reviewMs')),
        saveMs: metric(values('saveMs')),
        queue: metric(values('queue')),
        eventLoopLagMs: metric(values('eventLoopLagMs')),
        frameMs: metric(values('frameMs')),
      },
    };
  }

  dispose(): void {
    if (!this.monitoring) return;
    this.monitor.disable();
    this.monitoring = false;
  }

  private lag(): number {
    const lag = this.monitor.max / 1e6;
    this.monitor.reset();
    return Number.isFinite(lag) && lag > 0 ? lag : 0;
  }
}
