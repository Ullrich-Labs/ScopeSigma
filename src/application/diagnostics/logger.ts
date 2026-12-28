import type { ClientEvent } from "@/contracts/diagnostics";
import { v7 as uuidv7 } from "uuid";
import { catalogue, type Action, type Level } from "./catalogue";
import { sanitizeError } from "./sanitizer";
export type DiagnosticInput = {
  action: Action; subject_project_id?: string; actor_key?: string; actor_name?: string;
  outcome?: "ok" | "rejected" | "conflict" | "failed" | "dropped";
  http_method?: string; http_route?: string; http_status?: number; duration_ms?: number;
  request_id?: string; error?: unknown; detail_time?: Date; detail_count?: number; detail_label?: string;
};
export type DiagnosticRow = ReturnType<DiagnosticLogger["row"]>;
type Options = { now?: () => number; verbose?: () => boolean; stdout: (line: string) => void; write: (rows: DiagnosticRow[]) => Promise<void> };
const uuid = (value?: string) => value && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value) ? value : null;
const integer = (value?: number) => Number.isSafeInteger(value) && value! >= 0 ? value! : null;
export class DiagnosticLogger {
  readonly serverInstance = uuidv7();
  private stopped = false;
  private buffer: DiagnosticRow[] = [];
  private inFlight: Promise<void> | null = null;
  private minute = -1; private low = 0; private high = 0; private dropped = 0; private overflow = 0;
  constructor(private readonly options: Options) {}
  get pending() { return this.buffer.length; }
  row(level: Level, input: DiagnosticInput) {
    const declaration = catalogue[input.action];
    if (!declaration || !declaration.levels.includes(level)) throw Error("Invalid diagnostic action/level");
    const details = declaration.details;
    return { id: uuidv7(), time: new Date(this.options.now?.() ?? Date.now()), client_time: null as Date | null,
      level, source: "server" as "server" | "client", action: input.action, subject_project_id: uuid(input.subject_project_id),
      actor_key: uuid(input.actor_key), actor_name: input.actor_name && input.actor_name.length <= 80 && !/[\x00-\x1f\x7f]/.test(input.actor_name) ? input.actor_name : null,
      outcome: ["ok", "rejected", "conflict", "failed", "dropped"].includes(input.outcome ?? "") ? input.outcome! : null,
      http_method: /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(input.http_method ?? "") ? input.http_method! : null,
      http_route: /^\/api(?:\/[A-Za-z0-9_[\]-]+)*$/.test(input.http_route ?? "") ? input.http_route! : null,
      http_status: input.http_status && input.http_status >= 100 && input.http_status <= 599 ? input.http_status : null,
      duration_ms: integer(input.duration_ms), request_id: uuid(input.request_id), ...sanitizeError(input.error),
      detail_time: details.detail_time && input.detail_time instanceof Date && Number.isFinite(input.detail_time.getTime()) ? input.detail_time : null,
      detail_count: details.detail_count ? integer(input.detail_count) : null,
      detail_label: details.detail_label?.pattern?.test(input.detail_label ?? "") ? input.detail_label! : null,
      message: declaration.message, client_session: null as string | null, browser: null as string | null, server_instance: this.serverInstance };
  }
  private enqueue(row: DiagnosticRow) {
    if (this.buffer.length === 5000) { this.buffer.shift(); this.overflow++; }
    this.buffer.push(row);
  }
  private record(level: Level, input: DiagnosticInput) {
    try {
      const row = this.row(level, input);
      if (level === "error" || level === "warning" || this.options.verbose?.()) { try { this.options.stdout(JSON.stringify(row)); } catch {} }
      const minute = Math.floor(row.time.getTime() / 60000);
      if (minute !== this.minute) {
        if (this.dropped) { const summary = this.row("warning", { action: "diagnostics.events_dropped", detail_count: this.dropped, outcome: "dropped" }); this.enqueue(summary); try { this.options.stdout(JSON.stringify(summary)); } catch {} }
        this.minute = minute; this.low = this.high = this.dropped = 0;
      }
      const high = level === "error" || level === "warning";
      if (input.action !== "database.started_observed") {
        if ((high ? this.high >= 500 : this.low >= 2500)) { this.dropped++; return; }
        if (high) this.high++; else this.low++;
      }
      this.enqueue(row);
      // Schedule, never perform database work on the request's stack.
      if (this.buffer.length >= 100) queueMicrotask(() => { void this.flush(); });
    } catch { /* Logging is deliberately unable to fail the originating operation. */ }
  }
  error(input: DiagnosticInput) { this.record("error", input); }
  warn(input: DiagnosticInput) { this.record("warning", input); }
  info(input: DiagnosticInput) { this.record("info", input); }
  debug(input: DiagnosticInput) { if (this.options.verbose?.()) this.record("debug", input); }
  client(event: ClientEvent, clientSession: string, browser: string, actor: {actor_key?:string;actor_name?:string} = {}) {
    try {
      if (event.level === "debug" && !this.options.verbose?.()) return;
      const row = this.row(event.level, { action:event.action, ...actor, subject_project_id:event.projectId,
        outcome:event.outcome, detail_label:event.label, http_method:event.httpMethod, http_route:event.httpRoute,
        http_status:event.httpStatus, duration_ms:event.durationMs, request_id:event.requestId,
        error: event.errorName || event.errorCode || event.errorStack ? {name:event.errorName,code:event.errorCode,stack:event.errorStack} : undefined });
      row.source = "client"; row.client_time = new Date(event.clientTime); row.client_session = clientSession; row.browser = browser;
      if (event.level === "error" || event.level === "warning" || this.options.verbose?.()) { try { this.options.stdout(JSON.stringify(row)); } catch {} }
      this.enqueue(row);
      if (this.buffer.length >= 100) queueMicrotask(() => { void this.flush(); });
    } catch {}
  }
  /** Terminal: only an already active write may finish; never start another batch. */
  stop(): Promise<void> {
    this.stopped = true;
    return this.inFlight ?? Promise.resolve();
  }
  flush(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.performFlush().finally(() => { this.inFlight = null; });
    return this.inFlight;
  }
  private async performFlush() {
    const minute = Math.floor((this.options.now?.() ?? Date.now()) / 60000);
    if (minute !== this.minute && this.dropped) {
      const row = this.row("warning", { action: "diagnostics.events_dropped", detail_count: this.dropped, outcome: "dropped" });
      this.dropped = 0; this.minute = minute; this.low = this.high = 0;
      this.enqueue(row); try { this.options.stdout(JSON.stringify(row)); } catch {}
    }
    let remaining = this.buffer.length;
    while (remaining > 0 && !this.stopped) {
    const batch = this.buffer.slice(0, 100);
    if (!batch.length) return;
    try {
      await this.options.write(batch);
      remaining -= batch.length;
      const ids = new Set(batch.map(row => row.id));
      this.buffer = this.buffer.filter(row => !ids.has(row.id));
      if (this.overflow && this.buffer.length < 5000) {
        const count = this.overflow; this.overflow = 0;
        const row = this.row("warning", { action: "diagnostics.events_dropped", detail_count: count, outcome: "dropped" });
        this.enqueue(row); try { this.options.stdout(JSON.stringify(row)); } catch {}
      }
    } catch { return; /* Retain original rows and times for the next timer tick. */ }
    }
  }
}
