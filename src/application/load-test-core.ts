/**
 * Pure parts of the concurrent load test (scripts/dev/load-test.ts): target guards, seeded
 * randomness, weighted action scheduling, latency statistics, write accounting,
 * request-id reconciliation and the run verdict. No network, database, clock or
 * filesystem access here. Output carries ids, counts, statuses and timings only.
 */

/**
 * Allowlist for the HTTP target: plain `http:` origin only, either a Compose service
 * name without dots (e.g. `pilot`, reached on the task's project network) or a literal
 * loopback (`127.0.0.1`, `localhost`, `[::1]`) with an isolated-task port 3400–3499.
 * The written host must already be canonical, so numeric/hex loopback spellings,
 * trailing dots, IPv4-mapped IPv6, `0.0.0.0` and any dotted name are refused.
 */
export function baseUrlProblem(raw: string): string | null {
  let url: URL;
  try { url = new URL(raw); } catch { return "--base-url is not a valid URL."; }
  if (url.protocol !== "http:") return "--base-url must use http: (an isolated task target, never the live HTTPS site).";
  if (url.username || url.password) return "--base-url must not contain credentials.";
  if (url.pathname !== "/" || url.search || url.hash) return "--base-url must be an origin without path, query or fragment.";
  const written = /^http:\/\/([^/?#]*)/i.exec(raw.trim())?.[1] ?? "";
  const writtenHost = (written.startsWith("[") ? written.slice(0, written.indexOf("]") + 1) : written.split(":")[0]!).toLowerCase();
  if (writtenHost !== url.hostname) return "--base-url host must be written in canonical form.";
  if (isLoopbackHost(url.hostname)) {
    const port = Number(url.port);
    if (!(port >= 3400 && port <= 3499)) return "A loopback --base-url must use an isolated task port 3400–3499.";
    return null;
  }
  if (/^[a-z][a-z0-9_-]*$/.test(url.hostname)) return null;
  return "--base-url host must be a Compose service name without dots or a loopback address.";
}

/**
 * Isolation proof (a): the run happens inside an isolated task's Compose project.
 * A dotless service name such as `pilot` also exists in the live project, so the
 * project name itself must be an isolated `scopesigma-dev-*` project.
 */
export function composeProjectProblem(name: string | undefined): string | null {
  if (!name) return "COMPOSE_PROJECT_NAME is required: run only in an isolated task worktree and pass -e COMPOSE_PROJECT_NAME from its .env.";
  if (!/^scopesigma-dev-[a-z0-9-]+$/.test(name)) return "COMPOSE_PROJECT_NAME must be an isolated scopesigma-dev-* project (never the live project).";
  return null;
}

const approvedDatabase = /^scopesigma_(restore|load)_[a-z0-9_]+$/;
/** Query parameters with which pg would override host or database; refused outright. */
const overridingParameters = ["host", "hostaddr", "db", "database", "dbname", "port", "service"];

/**
 * Isolation proof (b): the reconciliation database is a restored/load copy on the isolated
 * project's `postgres` service (or a literal loopback). Never echo the URL.
 */
export function databaseUrlProblem(raw: string | undefined): string | null {
  if (!raw) return "LOAD_TEST_DATABASE_URL is required (writes are always part of the mix).";
  let url: URL;
  try { url = new URL(raw); } catch { return "LOAD_TEST_DATABASE_URL is not a valid PostgreSQL URL."; }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") return "LOAD_TEST_DATABASE_URL must use the postgres: or postgresql: scheme.";
  for (const key of url.searchParams.keys()) {
    if (overridingParameters.includes(key.toLowerCase())) return "LOAD_TEST_DATABASE_URL must not override host, port or database through query parameters.";
  }
  if (!["postgres", "127.0.0.1", "localhost", "[::1]"].includes(url.hostname.toLowerCase())) {
    return "LOAD_TEST_DATABASE_URL host must be the isolated project's postgres service or a loopback address.";
  }
  if (!approvedDatabase.test(approvedDatabaseName(raw) ?? "")) return "LOAD_TEST_DATABASE_URL must name a scopesigma_restore_* or scopesigma_load_* database.";
  return null;
}

/** The database name the URL selects (null when unparseable). Compare with `select current_database()`. */
export function approvedDatabaseName(raw: string): string | null {
  try { return decodeURIComponent(new URL(raw).pathname.replace(/^\//, "")); } catch { return null; }
}

/** The launcher's single-use nonce: 32 lowercase hex characters (secrets.token_hex(16)). */
export function nonceProblem(nonce: string | undefined): string | null {
  if (!nonce) return "LOAD_TEST_NONCE is required: run the load test only through scripts/dev/load-test.sh.";
  return /^[0-9a-f]{32}$/.test(nonce) ? null : "LOAD_TEST_NONCE must be 32 lowercase hex characters (from scripts/dev/load-test.sh).";
}

/**
 * Isolation proof (d), the guard: scripts/dev/load-test.sh writes this database comment only after
 * proving from the host that the postgres container belongs to the isolated task project.
 * The driver requires the exact marker before any HTTP request or write. Never echo the comment or nonce.
 */
export function isolationMarkerProblem(comment: string | null | undefined, project: string | undefined, nonce: string | undefined): string | null {
  if (composeProjectProblem(project) || nonceProblem(nonce)) return "The isolation marker cannot be checked without a valid project and nonce.";
  if (comment !== `scopesigma-load-test:${project}:${nonce}`) {
    return "The database does not carry this run's isolation marker from scripts/dev/load-test.sh (not a proven isolated task database).";
  }
  return null;
}

/** Session-level advisory lock key held by the driver for its whole run: one load test per database. */
export const loadTestLockKey = "7213400221000001";

/** Loopback hosts accepted by baseUrlProblem; the launcher always uses `pilot`, never these. */
export function isLoopbackHost(hostname: string): boolean {
  return ["127.0.0.1", "localhost", "[::1]"].includes(hostname.toLowerCase());
}

/**
 * Isolation proof (e), driver-side before the first write: the HTTP target's resolved addresses
 * hold at least one connection to the marked database (pg_stat_activity, after one read-only
 * request; the app pool keeps idle connections 30 s). Loopback base URLs are skipped.
 */
export function httpBindingProblem(input: { hostname: string; addresses: readonly string[]; connections: number }): string | null {
  if (isLoopbackHost(input.hostname)) return null;
  if (!input.addresses.length || !(input.connections >= 1)) {
    return "HTTP target is not connected to the marked database; no workload write was sent.";
  }
  return null;
}

/** Name an offending CLI argument without its value (a `--flag=value` may carry a secret). */
export function argumentLabel(raw: string): string {
  const flag = /^--[a-z][a-z0-9-]*/i.exec(raw)?.[0];
  return flag ? `Unknown argument ${flag}.` : "Unexpected positional argument.";
}

export interface ProjectIdentity { id: string; changeSequence: number }

/**
 * Isolation proof (c), read-only: the HTTP target and the reconciliation database hold the
 * same projects at the same sequences. Every target project's editing snapshot sequence must
 * equal its database sequence. Returns problems (ids and counts only); empty means identical.
 */
export function identityProblems(input: { httpProjects: readonly ProjectIdentity[]; dbProjects: readonly ProjectIdentity[];
  targets: readonly { projectId: string; httpSequence: number | null }[] }): string[] {
  const problems: string[] = [];
  const db = new Map(input.dbProjects.map(row => [row.id, row.changeSequence]));
  const http = new Map(input.httpProjects.map(row => [row.id, row.changeSequence]));
  const onlyHttp = [...http.keys()].filter(id => !db.has(id)).length;
  const onlyDb = [...db.keys()].filter(id => !http.has(id)).length;
  if (onlyHttp || onlyDb || http.size !== input.httpProjects.length) problems.push(`project sets differ: ${onlyHttp} only over HTTP, ${onlyDb} only in the database`);
  const sequenceDiffs = [...http.entries()].filter(([id, sequence]) => db.has(id) && db.get(id) !== sequence).length;
  if (sequenceDiffs) problems.push(`${sequenceDiffs} project sequence(s) differ between HTTP and the database`);
  for (const target of input.targets) {
    if (target.httpSequence === null || target.httpSequence !== db.get(target.projectId)) problems.push(`target ${target.projectId}: editing snapshot sequence differs from the database`);
  }
  return problems;
}

function maxOf(values: Iterable<number>, empty = 0): number {
  let result = Number.NEGATIVE_INFINITY, any = false;
  for (const value of values) { any = true; if (value > result) result = value; }
  return any ? result : empty;
}
function minOf(values: Iterable<number>, empty = 0): number {
  let result = Number.POSITIVE_INFINITY, any = false;
  for (const value of values) { any = true; if (value < result) result = value; }
  return any ? result : empty;
}

/** Deterministic 32-bit PRNG (mulberry32). Returns values in [0, 1). */
export function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Derive an independent per-user seed from the run seed. */
export function deriveSeed(seed: number, index: number): number {
  return (Math.imul(seed >>> 0, 0x9e3779b1) + Math.imul(index + 1, 0x85ebca6b)) >>> 0;
}

export type ActionKind =
  | "projects.list" | "scope.snapshot" | "scope.detail" | "editing.snapshot" | "plan" | "baselines.list"
  | "baselines.compare" | "report.html" | "report.xlsx" | "export" | "refresh.preview"
  | "write.scope.revise" | "write.scope.revise.hot" | "write.baseline";

/** Weighted pilot mix: mostly reads, about a quarter writes, a small refresh-preview share. */
export const defaultActionWeights: Readonly<Record<ActionKind, number>> = {
  "projects.list": 6, "scope.snapshot": 14, "scope.detail": 10, "editing.snapshot": 8, "plan": 6,
  "baselines.list": 5, "baselines.compare": 6, "report.html": 3, "report.xlsx": 3, "export": 3,
  "refresh.preview": 2, "write.scope.revise": 12, "write.scope.revise.hot": 10, "write.baseline": 2,
};

export function pickWeighted<K extends string>(weights: Readonly<Record<K, number>>, random: () => number): K {
  const entries = (Object.entries(weights) as [K, number][]).filter(([, weight]) => weight > 0);
  const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
  if (!entries.length || !(total > 0)) throw new Error("At least one positive action weight is required.");
  let roll = random() * total;
  for (const [key, weight] of entries) {
    roll -= weight;
    if (roll < 0) return key;
  }
  return entries[entries.length - 1]![0];
}

/** A fixed, reproducible schedule of actions for one user. */
export function scheduleActions(seed: number, count: number, weights: Readonly<Record<ActionKind, number>> = defaultActionWeights): ActionKind[] {
  const random = createRandom(seed);
  return Array.from({ length: count }, () => pickWeighted(weights, random));
}

/** Nearest-rank percentile of an unsorted sample (0 for an empty sample). */
export function percentile(values: readonly number[], p: number): number {
  if (!values.length) return 0;
  if (!(p >= 0 && p <= 100)) throw new Error("Percentile must be between 0 and 100.");
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1]!;
}

export type StatusBucket = "2xx" | "3xx" | "409" | "422" | "503" | "5xx" | "4xx" | "network";

export function statusBucket(status: number | null): StatusBucket {
  if (status === null) return "network";
  if (status >= 200 && status < 300) return "2xx";
  if (status >= 300 && status < 400) return "3xx";
  if (status === 409 || status === 422 || status === 503) return String(status) as StatusBucket;
  if (status >= 500) return "5xx";
  return "4xx";
}

export interface RequestSample { route: string; status: number | null; ms: number }

export interface RouteSummary {
  route: string; n: number; p50: number; p95: number; max: number;
  /** Share of requests that did not succeed outright: 3xx, 5xx (including 503), other 4xx, network. 409/422 are counted separately. */
  errorRate: number; statusCounts: Record<StatusBucket, number>;
}

const round = (value: number) => Math.round(value * 10) / 10;
const emptyCounts = (): Record<StatusBucket, number> => ({ "2xx": 0, "3xx": 0, "409": 0, "422": 0, "503": 0, "5xx": 0, "4xx": 0, network: 0 });

export function summarizeRoutes(samples: readonly RequestSample[]): RouteSummary[] {
  const byRoute = new Map<string, RequestSample[]>();
  for (const sample of samples) {
    const rows = byRoute.get(sample.route);
    if (rows) rows.push(sample); else byRoute.set(sample.route, [sample]);
  }
  return [...byRoute.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([route, rows]) => {
    const statusCounts = emptyCounts();
    for (const row of rows) statusCounts[statusBucket(row.status)] += 1;
    const errors = statusCounts["3xx"] + statusCounts["503"] + statusCounts["5xx"] + statusCounts["4xx"] + statusCounts.network;
    const latencies = rows.map(row => row.ms);
    return { route, n: rows.length, p50: round(percentile(latencies, 50)), p95: round(percentile(latencies, 95)),
      max: round(maxOf(latencies)), errorRate: round((errors / rows.length) * 100) / 100, statusCounts };
  });
}

export interface LockSample { waiters: number; ungranted: number; maxWaitMs: number }
export interface LockSummary { samples: number; samplesWithWaiters: number; maxWaiters: number; maxUngranted: number; maxWaitMs: number; p95Waiters: number }

export function summarizeLocks(samples: readonly LockSample[]): LockSummary {
  return {
    samples: samples.length,
    samplesWithWaiters: samples.filter(sample => sample.waiters > 0 || sample.ungranted > 0).length,
    maxWaiters: maxOf(samples.map(sample => sample.waiters)),
    maxUngranted: maxOf(samples.map(sample => sample.ungranted)),
    maxWaitMs: round(maxOf(samples.map(sample => sample.maxWaitMs))),
    p95Waiters: percentile(samples.map(sample => sample.waiters), 95),
  };
}

export function summarizeBursts(participants: readonly number[]): { bursts: number; minParticipants: number; avgParticipants: number } {
  return { bursts: participants.length, minParticipants: minOf(participants),
    avgParticipants: participants.length ? round(participants.reduce((sum, value) => sum + value, 0) / participants.length) : 0 };
}

/**
 * One write attempt chain under a single request id. A retryable 503 or a network
 * failure is retried with the same id and body (idempotent replay); a 409 ends the
 * chain and the client re-reads base revisions before issuing a new request id.
 * `unknown` = the client never learned the result (network, 5xx, exhausted 503);
 * reconciliation resolves it by receipt.
 */
export type WriteOutcome = "committed" | "conflict" | "validation" | "error" | "unknown";
export interface WriteRecord {
  requestId: string; kind: "changeSet.create" | "scope.revise"; projectId: string; user: number;
  attempts: number; statuses: (number | null)[]; outcome: WriteOutcome;
  committedSequence: number | null; replayed: boolean; errorCode: string | null;
}

export function classifyWrite(lastStatus: number | null): WriteOutcome {
  if (lastStatus === null || lastStatus >= 500) return "unknown";
  if (lastStatus >= 200 && lastStatus < 300) return "committed";
  if (lastStatus === 409) return "conflict";
  if (lastStatus === 400 || lastStatus === 422) return "validation";
  return "error";
}

/** Should a write chain resend the same request id? */
export function shouldRetryWrite(status: number | null, retryable: boolean, attempts: number, maxRetries: number): boolean {
  return attempts <= maxRetries && (status === null || (status === 503 && retryable));
}

export type BaselineOutcome = "created" | "conflict" | "unknown" | "error";
export function classifyBaseline(status: number | null): BaselineOutcome {
  if (status === null || status >= 500) return "unknown";
  if (status >= 200 && status < 300) return "created";
  if (status === 409) return "conflict";
  return "error";
}
export interface BaselineRecord { projectId: string; user: number; status: number | null; outcome: BaselineOutcome; baselineId: string | null; snapshotSequence: number | null; observedSequence: number | null; errorCode: string | null }

export interface ReceiptRow { requestId: string; projectId: string; committedSequence: number }
export interface ProjectCounters { projectId: string; changeSequence: number; receipts: number }
export interface StoredBaseline { id: string; projectId: string; snapshotSequence: number }

export interface ReconciliationInput {
  writes: readonly WriteRecord[];
  baselines: readonly BaselineRecord[];
  /** Receipts in the database whose request id is one of `writes`. */
  receipts: readonly ReceiptRow[];
  before: readonly ProjectCounters[];
  after: readonly ProjectCounters[];
  /** Sequences above each project's before-sequence that have at least one audit event. */
  auditedSequences: Readonly<Record<string, readonly number[]>>;
  /** Request ids whose receipt has its stored effect: the change set, or the scope revision of that entity at that sequence. */
  evidencedRequestIds: readonly string[];
  /** Baseline ids per target project before the run. */
  baselinesBefore: Readonly<Record<string, readonly string[]>>;
  /** All baselines of the target projects after the run. */
  baselinesAfter: readonly StoredBaseline[];
}

export interface ReconciliationResult {
  ok: boolean;
  intended: number; committed: number; refused: number; unknown: number; unknownCommitted: number; replayed: number;
  duplicates: number; lost: number; phantom: number; projectMismatches: number; sequenceMismatches: number;
  missingAudit: number; missingRevision: number; sequenceIntervalOk: boolean;
  baselinesCreated: number; baselinesUnknown: number; baselinesUnknownMatched: number; baselinesNew: number; baselinesMissing: number;
  baselinesMismatched: number; baselinesDuplicate: number; baselinesUnexplained: number;
  projects: { projectId: string; sequenceDelta: number; receiptDelta: number; committedWrites: number; intervalOk: boolean;
    baselineDelta: number; createdBaselines: number; unknownBaselines: number; ok: boolean }[];
  problems: string[];
}

/**
 * Compare intended writes with committed state (the load test must be the only writer):
 * - every committed write has exactly one receipt with its project and committed sequence (else lost);
 * - a refused write (409/422/400/other 4xx) has no receipt (else phantom);
 * - every receipt belongs to the project the write targeted, whatever the HTTP outcome;
 * - no request id or (project, sequence) is committed twice;
 * - per project, this run's receipt sequences are exactly before+1 … after, and the
 *   receipt delta equals them (no gap from a foreign writer, no duplicate);
 * - every receipt sequence has an audit event and its stored effect (missingRevision);
 * - baselines: 2xx ids are distinct; each is a new stored baseline of its project whose
 *   snapshot equals the observed and returned sequence; every other new baseline is matched
 *   one-to-one to an unknown outcome of that project at the same observed sequence; every
 *   new snapshot is ≤ the project's after-sequence.
 */
export function reconcile(input: ReconciliationInput): ReconciliationResult {
  const problems: string[] = [];
  const receiptsById = new Map<string, ReceiptRow[]>();
  for (const receipt of input.receipts) {
    const rows = receiptsById.get(receipt.requestId);
    if (rows) rows.push(receipt); else receiptsById.set(receipt.requestId, [receipt]);
  }
  const requestCounts = new Map<string, number>();
  for (const write of input.writes) requestCounts.set(write.requestId, (requestCounts.get(write.requestId) ?? 0) + 1);

  let duplicates = 0, lost = 0, phantom = 0, projectMismatches = 0, sequenceMismatches = 0, missingAudit = 0, missingRevision = 0;
  for (const [requestId, count] of requestCounts) if (count > 1) { duplicates += count - 1; problems.push(`request id tracked ${count} times: ${requestId}`); }
  for (const [requestId, rows] of receiptsById) if (rows.length > 1) { duplicates += rows.length - 1; problems.push(`request id has ${rows.length} receipts: ${requestId}`); }

  const sequencesByProject = new Map<string, Map<number, string>>();
  const evidenced = new Set(input.evidencedRequestIds);
  const noteReceipt = (receipt: ReceiptRow) => {
    const seen = sequencesByProject.get(receipt.projectId) ?? new Map<number, string>();
    const other = seen.get(receipt.committedSequence);
    if (other && other !== receipt.requestId) { duplicates += 1; problems.push(`sequence ${receipt.committedSequence} committed twice in ${receipt.projectId}`); }
    seen.set(receipt.committedSequence, receipt.requestId);
    sequencesByProject.set(receipt.projectId, seen);
    if (!evidenced.has(receipt.requestId)) { missingRevision += 1; problems.push(`receipt without stored revision/change set: ${receipt.requestId}`); }
  };

  const committedPerProject = new Map<string, number>();
  const countCommitted = (projectId: string) => committedPerProject.set(projectId, (committedPerProject.get(projectId) ?? 0) + 1);
  let committed = 0, refused = 0, unknown = 0, unknownCommitted = 0, replayed = 0;
  for (const write of input.writes) {
    const rows = receiptsById.get(write.requestId) ?? [];
    const receipt = rows[0];
    if (write.replayed) replayed += 1;
    if (receipt && receipt.projectId !== write.projectId) {
      projectMismatches += 1; problems.push(`receipt project differs from the targeted project: ${write.requestId}`);
    }
    if (write.outcome === "committed") {
      committed += 1;
      if (!receipt) { lost += 1; problems.push(`committed write has no receipt: ${write.requestId}`); continue; }
      if (receipt.committedSequence !== write.committedSequence) { sequenceMismatches += 1; problems.push(`receipt sequence differs from response: ${write.requestId}`); }
    } else if (write.outcome === "unknown") {
      unknown += 1;
      if (!receipt) continue;
      unknownCommitted += 1;
    } else {
      refused += 1;
      if (receipt) { phantom += 1; problems.push(`refused write (${write.outcome}) has a receipt: ${write.requestId}`); }
      continue;
    }
    noteReceipt(receipt);
    countCommitted(receipt.projectId);
  }

  for (const [projectId, sequences] of sequencesByProject) {
    const audited = new Set(input.auditedSequences[projectId] ?? []);
    for (const sequence of sequences.keys()) if (!audited.has(sequence)) { missingAudit += 1; problems.push(`sequence ${sequence} in ${projectId} has no audit event`); }
  }

  const beforeById = new Map(input.before.map(row => [row.projectId, row]));
  const afterById = new Map(input.after.map(row => [row.projectId, row]));
  let baselinesMissing = 0, baselinesNew = 0, baselinesMismatched = 0, baselinesUnexplained = 0, baselinesUnknownMatched = 0;
  const createdAll = input.baselines.filter(baseline => baseline.outcome === "created");
  const storedById = new Map(input.baselinesAfter.map(row => [row.id, row]));
  const createdIdCounts = new Map<string, number>();
  for (const record of createdAll) if (record.baselineId) createdIdCounts.set(record.baselineId, (createdIdCounts.get(record.baselineId) ?? 0) + 1);
  let baselinesDuplicate = 0;
  for (const [id, count] of createdIdCounts) if (count > 1) { baselinesDuplicate += count - 1; problems.push(`baseline id returned ${count} times: ${id}`); }
  const unknownAll = input.baselines.filter(baseline => baseline.outcome === "unknown");
  let sequenceIntervalOk = true;
  const projects = input.after.map(after => {
    const before = beforeById.get(after.projectId);
    const committedWrites = committedPerProject.get(after.projectId) ?? 0;
    const sequenceDelta = before ? after.changeSequence - before.changeSequence : Number.NaN;
    const receiptDelta = before ? after.receipts - before.receipts : Number.NaN;
    const sequences = [...(sequencesByProject.get(after.projectId)?.keys() ?? [])].sort((a, b) => a - b);
    const intervalOk = before !== undefined && sequences.length === sequenceDelta
      && sequences.every((sequence, index) => sequence === before.changeSequence + 1 + index);
    if (!intervalOk) { sequenceIntervalOk = false; problems.push(`project ${after.projectId}: receipt sequences are not exactly ${before ? before.changeSequence + 1 : "?"}…${after.changeSequence}`); }

    const beforeIds = new Set(input.baselinesBefore[after.projectId] ?? []);
    const fresh = input.baselinesAfter.filter(baseline => baseline.projectId === after.projectId && !beforeIds.has(baseline.id));
    baselinesNew += fresh.length;
    const created = createdAll.filter(baseline => baseline.projectId === after.projectId);
    const unknownRecords = unknownAll.filter(baseline => baseline.projectId === after.projectId);
    // Each 2xx must be a new stored baseline of this project, at the sequence it observed and returned.
    let missing = 0, mismatched = 0;
    for (const record of created) {
      const stored = record.baselineId ? storedById.get(record.baselineId) : undefined;
      if (!stored || beforeIds.has(stored.id) || stored.projectId !== record.projectId) { missing += 1; continue; }
      if (record.snapshotSequence === null || record.snapshotSequence !== record.observedSequence || stored.snapshotSequence !== record.snapshotSequence) mismatched += 1;
    }
    baselinesMissing += missing; baselinesMismatched += mismatched;
    if (missing) problems.push(`project ${after.projectId}: ${missing} created baseline(s) not stored as new baselines of this project`);
    if (mismatched) problems.push(`project ${after.projectId}: ${mismatched} created baseline(s) differ from the observed/returned/stored sequence`);
    // Remaining new rows must be explained one-to-one by unknown outcomes at the same observed sequence.
    const createdIds = new Set(created.flatMap(record => record.baselineId ? [record.baselineId] : []));
    const unmatchedUnknown = unknownRecords.map(record => record.observedSequence);
    let unexplained = 0;
    for (const row of fresh) {
      if (createdIds.has(row.id)) continue;
      const index = unmatchedUnknown.indexOf(row.snapshotSequence);
      if (index >= 0) { unmatchedUnknown.splice(index, 1); baselinesUnknownMatched += 1; } else unexplained += 1;
    }
    baselinesUnexplained += unexplained;
    if (unexplained) problems.push(`project ${after.projectId}: ${unexplained} new baseline(s) not explained by a created or unknown request`);
    const lateSnapshots = fresh.filter(baseline => baseline.snapshotSequence > after.changeSequence).length;
    if (lateSnapshots) problems.push(`project ${after.projectId}: ${lateSnapshots} new baseline(s) above the after-sequence`);
    const baselineDeltaOk = !missing && !mismatched && !unexplained && !lateSnapshots;
    const unknownBaselines = unknownRecords.length;

    const countsOk = sequenceDelta === committedWrites && receiptDelta === committedWrites;
    if (!countsOk) problems.push(`project ${after.projectId}: sequence +${sequenceDelta}, receipts +${receiptDelta}, committed ${committedWrites}`);
    const ok = countsOk && intervalOk && baselineDeltaOk;
    return { projectId: after.projectId, sequenceDelta, receiptDelta, committedWrites, intervalOk,
      baselineDelta: fresh.length, createdBaselines: created.length, unknownBaselines, ok };
  });
  for (const projectId of committedPerProject.keys()) {
    if (!afterById.has(projectId)) problems.push(`committed writes in an untracked project: ${projectId}`);
  }
  for (const baseline of createdAll) {
    if (!afterById.has(baseline.projectId)) { baselinesMissing += 1; problems.push(`baseline created in an untracked project: ${baseline.projectId}`); }
  }

  return {
    ok: problems.length === 0, intended: input.writes.length, committed, refused, unknown, unknownCommitted, replayed,
    duplicates, lost, phantom, projectMismatches, sequenceMismatches, missingAudit, missingRevision, sequenceIntervalOk,
    baselinesCreated: createdAll.length, baselinesUnknown: unknownAll.length, baselinesUnknownMatched, baselinesNew, baselinesMissing,
    baselinesMismatched, baselinesDuplicate, baselinesUnexplained, projects, problems,
  };
}

export interface VerdictInput {
  samples: readonly RequestSample[];
  writes: readonly WriteRecord[];
  baselines: readonly BaselineRecord[];
  projects: readonly string[];
  hotProject: string;
  /** Participants per contention burst (empty when bursts are disabled). */
  burstParticipants: readonly number[];
  /** Request ids that have a receipt in the database (resolves unknown outcomes). */
  receiptRequestIds: readonly string[];
  reconciliationOk: boolean;
}
export interface Verdict { exitCode: 0 | 1 | 3; reasons: string[]; transientRecovered: number }

/** Routes whose 409 is an expected outcome: editing writes and baseline creation. No 422 is expected in this mix. */
const conflictRoutes = (route: string) => route.startsWith("POST /api/projects/[id]/editing") || route === "POST /api/projects/[id]/baselines";

/**
 * Exit 1 for a reconciliation mismatch; otherwise exit 3 when the workload did not run
 * cleanly: an unresolved write (unknown, validation, error), an unknown/failed baseline, an
 * unrecovered 503 or network failure, any other 5xx, 3xx or unexpected 4xx (anything but
 * 409 on writes/baselines; 422 is not expected), no committed scope edit in a target
 * project, no 409 on the hot project although a burst had ≥ 2 participants, or no writes.
 * Unknown writes resolved by a receipt are reported separately (still exit 3).
 * A 503/network failure later recovered by a same-request-id retry is reported, not failed.
 */
export function runVerdict(input: VerdictInput): Verdict {
  const reasons: string[] = [];
  const recoveredChains = input.writes.filter(write => write.outcome === "committed" || write.outcome === "conflict");
  const transientRecovered = recoveredChains.reduce((sum, write) => sum + write.statuses.filter(status => status === 503 || status === null).length, 0);
  const transientTotal = input.samples.filter(sample => sample.status === 503 || sample.status === null).length;
  if (transientTotal > transientRecovered) reasons.push(`${transientTotal - transientRecovered} unrecovered 503/network failure(s)`);
  const other5xx = input.samples.filter(sample => sample.status !== null && sample.status >= 500 && sample.status !== 503).length;
  if (other5xx) reasons.push(`${other5xx} 5xx response(s)`);
  const redirects = input.samples.filter(sample => statusBucket(sample.status) === "3xx").length;
  if (redirects) reasons.push(`${redirects} redirect response(s)`);
  const unexpected4xx = input.samples.filter(sample => sample.status !== null && sample.status >= 400 && sample.status < 500
    && !(sample.status === 409 && conflictRoutes(sample.route))).length;
  if (unexpected4xx) reasons.push(`${unexpected4xx} unexpected 4xx response(s)`);
  const withReceipt = new Set(input.receiptRequestIds);
  const unresolved = input.writes.filter(write => write.outcome === "validation" || write.outcome === "error"
    || (write.outcome === "unknown" && !withReceipt.has(write.requestId))).length;
  if (unresolved) reasons.push(`${unresolved} unresolved write(s)`);
  const receiptResolved = input.writes.filter(write => write.outcome === "unknown" && withReceipt.has(write.requestId)).length;
  if (receiptResolved) reasons.push(`${receiptResolved} write(s) without a client answer, resolved by receipt`);
  const badBaselines = input.baselines.filter(baseline => baseline.outcome === "unknown" || baseline.outcome === "error").length;
  if (badBaselines) reasons.push(`${badBaselines} unresolved baseline request(s)`);
  if (!input.writes.length) reasons.push("no writes were attempted");
  for (const projectId of input.projects) {
    if (!input.writes.some(write => write.kind === "scope.revise" && write.projectId === projectId && write.outcome === "committed")) {
      reasons.push(`no committed scope edit in project ${projectId}`);
    }
  }
  // Contention is only expected once at least one burst had two or more participants.
  if (maxOf(input.burstParticipants) >= 2 && !input.writes.some(write => write.projectId === input.hotProject && write.outcome === "conflict")) {
    reasons.push("contention bursts ran but the hot project saw no 409");
  }
  if (!input.reconciliationOk) return { exitCode: 1, reasons: ["reconciliation mismatch", ...reasons], transientRecovered };
  return { exitCode: reasons.length ? 3 : 0, reasons, transientRecovered };
}
