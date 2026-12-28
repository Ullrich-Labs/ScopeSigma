import { diagnostics } from "@/application/diagnostics";
import { ClientBuckets } from "./client-buckets";
import { createHash, randomBytes } from "node:crypto";
import { ApplicationError } from "@/application/errors";
import { parseAdminPasswordHash, verifyAdminPassword, type AdminPasswordHash } from "@/application/admin-password";
import { purgeConnectionProblem, type PurgeConnectionProblem } from "@/config/database-connections";

export type AdminStatus = { configured: boolean; problem?: "INVALID_PASSWORD_HASH" | PurgeConnectionProblem };
const expired = () => new ApplicationError({ code: "ADMIN_SESSION_EXPIRED", httpStatus: 401, message: "Your super admin session has expired. Enter the admin password again." });
const busy = () => new ApplicationError({ code: "ADMIN_BUSY", httpStatus: 429, message: "Super admin login is busy. Try again shortly.", details: { retryAfter: 5 } });
export class AdminFailureLimiter {
  private failures: number[] = [];
  constructor(private readonly now: () => number = Date.now, private readonly maximum = 5) {}
  retryAfter(): number {
    const now = this.now();
    this.failures = this.failures.filter(time => time > now - 15 * 60_000);
    return this.failures.length >= this.maximum ? Math.max(1, Math.ceil((this.failures[0]! + 15 * 60_000 - now) / 1000)) : 0;
  }
  fail() { this.failures.push(this.now()); }
}
type Session = { created: number; touched: number };
export type AdminSessionLease = { assertValid: () => void; complete: () => void; revoke: () => void };
export class AdminAccess {
  readonly status: AdminStatus;
  private readonly hash?: AdminPasswordHash;
  private readonly sessions = new Map<string, Session>();
  private readonly limiter: AdminFailureLimiter;
  private readonly clients: ClientBuckets<AdminFailureLimiter>;
  private active = false;
  private waiting: Array<{ start: () => void }> = [];
  constructor(environment: Record<string, string | undefined>, private readonly now: () => number = Date.now,
    private readonly verify = verifyAdminPassword, private readonly queueDeadlineMs = 10_000) {
    const raw = environment.SCOPESIGMA_ADMIN_PASSWORD_HASH;
    this.hash = raw ? parseAdminPasswordHash(raw) : undefined;
    const connectionProblem = purgeConnectionProblem(environment);
    this.status = !raw ? { configured: false } : !this.hash ? { configured: false, problem: "INVALID_PASSWORD_HASH" }
      : connectionProblem ? { configured: false, problem: connectionProblem } : { configured: true };
    this.limiter = new AdminFailureLimiter(now);
    this.clients = new ClientBuckets(() => new AdminFailureLimiter(now, 3), 900_000, now);
  }
  private enabled() {
    if (!this.status.configured) throw new ApplicationError({ code: "ADMIN_DISABLED", httpStatus: 403, message: "Super admin is not configured on this server." });
  }
  private admitted(client: string) {
    const retryAfter = this.clients.get(client).retryAfter() || this.limiter.retryAfter();
    if (retryAfter) throw new ApplicationError({ code: "ADMIN_RATE_LIMITED", httpStatus: 429, message: "Too many failed attempts. Try again after the waiting period.", details: { retryAfter } });
  }
  private async slot(): Promise<void> {
    if (!this.active) { this.active = true; return; }
    if (this.waiting.length >= 4) throw busy();
    await new Promise<void>((resolve, reject) => {
      const queuedAt = Date.now();
      const waiter = { start: () => { clearTimeout(timer); if (Date.now() - queuedAt >= this.queueDeadlineMs) { reject(busy()); this.release(); } else resolve(); } };
      const timer = setTimeout(() => { this.waiting = this.waiting.filter(item => item !== waiter); reject(busy()); }, this.queueDeadlineMs);
      this.waiting.push(waiter);
    });
  }
  private release() {
    const next = this.waiting.shift();
    if (next) next.start(); else this.active = false;
  }
  async login(password: string, client = "unknown"): Promise<{ token: string }> {
    this.enabled(); this.admitted(client);
    await this.slot();
    try {
      this.admitted(client);
      if (!await this.verify(password, this.hash!)) {
        this.clients.get(client).fail(); this.limiter.fail(); this.admitted(client);
        throw new ApplicationError({ code: "ADMIN_NOT_AUTHORIZED", httpStatus: 401, message: "The admin password is incorrect." });
      }
      this.prune();
      if (this.sessions.size >= 16) this.sessions.delete(this.sessions.keys().next().value!);
      const token = randomBytes(32).toString("base64url"), time = this.now();
      this.sessions.set(this.digest(token), { created: time, touched: time });
      return { token };
    } finally { this.release(); }
  }
  private digest(value: string) { return createHash("sha256").update(value).digest("hex"); }
  private prune() {
    const time = this.now();
    for (const [key, session] of this.sessions) if (time - session.touched >= 15 * 60_000 || time - session.created >= 60 * 60_000) this.sessions.delete(key);
  }
  require(request: Request): AdminSessionLease {
    this.enabled();
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(request.headers.get("authorization") ?? "")?.[1];
    if (!token) throw expired();
    const key = this.digest(token);
    const touch = () => { this.prune(); const session = this.sessions.get(key); if (!session) throw expired(); session.touched = this.now(); };
    touch();
    return { assertValid: touch, complete: () => { this.prune(); const session = this.sessions.get(key); if (session) session.touched = this.now(); }, revoke: () => { this.sessions.delete(key); } };
  }
}
const shared = globalThis as typeof globalThis & { scopeSigmaAdminAccess?: AdminAccess };
export function getAdminAccess(): AdminAccess {
  if (!shared.scopeSigmaAdminAccess) {
    shared.scopeSigmaAdminAccess = new AdminAccess(process.env);
    if (shared.scopeSigmaAdminAccess.status.problem) diagnostics.error({ action: "server.admin_configuration_invalid" });
  }
  return shared.scopeSigmaAdminAccess;
}
export function requireAdminSession(request: Request) { return getAdminAccess().require(request); }
