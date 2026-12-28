/** One process-wide scheduler; database advisory locking also serializes processes. */
export class DiagnosticPruning {
  private stopped = false;
  private count = 0;
  private inFlight: Promise<void> | null = null;
  private started = false;
  private timer?: ReturnType<typeof setInterval>;
  constructor(private readonly run: () => Promise<void>) {}
  start() {
    if (this.started || this.stopped) return;
    this.started = true;
    this.timer = setInterval(() => { void this.prune(); }, 600000).unref();
    void this.prune();
  }
  stop() { this.stopped = true; clearInterval(this.timer); }
  inserted(rows: number) {
    if (this.stopped) return;
    this.count += rows;
    if (this.count >= 10000) void this.prune();
  }
  prune(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.inFlight) return this.inFlight;
    const before = this.count;
    this.inFlight = (async () => {
      try { await this.run(); this.count -= before; }
      catch { /* Never recursively log sink failures; retain the count for retry. */ }
    })().finally(() => { this.inFlight = null; });
    return this.inFlight;
  }
}
