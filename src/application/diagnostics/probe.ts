import type { DiagnosticLogger } from "./logger";
export class DatabaseProbe {
  private previous: Date | null = null; private initialized = false; private outage: number | null = null; private running = false;
  databaseStartedAt: Date | null = null;
  constructor(private readonly logger: DiagnosticLogger, private readonly read: (includeBaseline: boolean) => Promise<{ started: Date; baseline: Date | null }>, private readonly now = Date.now) {}
  async tick() {
    if (this.running) return; this.running = true;
    try {
      const { started, baseline } = await this.read(!this.initialized);
      const previous = this.initialized ? this.previous : baseline;
      if (this.outage !== null) this.logger.info({ action: "database.connection_restored", detail_count: Math.floor((this.now() - this.outage) / 1000) });
      this.outage = null;
      if (previous && previous.getTime() !== started.getTime()) this.logger.warn({ action: "database.restarted", detail_time: started });
      if (!this.initialized || !previous || previous.getTime() !== started.getTime()) this.logger.info({ action: "database.started_observed", detail_time: started });
      this.previous = this.databaseStartedAt = started; this.initialized = true;
    } catch (error) {
      if (error instanceof Error && /timeout exceeded when trying to connect|timeout exceeded when waiting for an available client/i.test(error.message)) return;
      this.databaseStartedAt = null;
      if (this.outage === null) { this.outage = this.now(); this.logger.warn({ action: "database.connection_lost", error }); }
    } finally { this.running = false; }
  }
}
