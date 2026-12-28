/**
 * Concurrent load test for an ISOLATED, restored ScopeSigma copy (never live).
 * Simulates N named-profile users doing a weighted pilot mix of reads, edits in a
 * Change Set, deliberate same-entity contention, baseline creation and a refresh
 * preview. Measures per-route latency/status, samples PostgreSQL lock waits, and
 * reconciles every write's request id against the database.
 *
 * Run ONLY through the host launcher (see docs/operations/RECOVERY_RUNBOOK.md "Concurrent load test on a restored copy"):
 *   scripts/dev/load-test.sh --database scopesigma_restore_<name> --out <host dir> -- \
 *     --users 5 --duration-s 180 --seed 1 --project <uuid> [--project <uuid> ...] --out /out/run.json
 * The launcher proves from the host that pilot, postgres and LOAD_TEST_DATABASE_URL belong to the
 * isolated task project, then writes a database comment carrying LOAD_TEST_NONCE (passed via the environment).
 * Immediately after connecting, before any HTTP request or write, this driver takes a session advisory lock (one load test per
 * database, held for the whole run), then requires that exact marker and consumes it (single use); a direct run (e.g. from the
 * live operations image) finds none and exits 2 with nothing sent.
 * Operator-supplied guards remain as defence in depth: http base URL on a dotless Compose service or
 * loopback 3400–3499, COMPOSE_PROJECT_NAME=scopesigma-dev-*, and a scopesigma_restore_* or scopesigma_load_*
 * LOAD_TEST_DATABASE_URL that current_database() confirms. A read-only identity pre-check then compares
 * the HTTP project list and target sequences with the database, and immediately before the first write the
 * base-URL host's resolved addresses must hold a connection to this database (pg_stat_activity); after it,
 * a canary write's receipt is a final consistency check. Lock sampling needs superuser or pg_read_all_stats.
 * Exit codes: 0 ok, 1 reconciliation mismatch, 2 usage/setup/canary/crash,
 * 3 workload failure (see runVerdict in src/application/load-test-core.ts).
 * Output and stdout contain ids, counts, statuses and timings only, never project text.
 */
import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "pg";
import {
  approvedDatabaseName, argumentLabel, baseUrlProblem, classifyBaseline, classifyWrite, composeProjectProblem, createRandom, databaseUrlProblem, identityProblems, defaultActionWeights, deriveSeed, httpBindingProblem, isolationMarkerProblem, isLoopbackHost, loadTestLockKey, nonceProblem, pickWeighted,
  reconcile, runVerdict, shouldRetryWrite, statusBucket, summarizeBursts, summarizeLocks, summarizeRoutes,
  type ActionKind, type BaselineRecord, type LockSample, type ProjectCounters, type RequestSample, type StoredBaseline, type WriteRecord,
} from "../../src/application/load-test-core";

class SetupError extends Error {}

interface Options {
  baseUrl: string; users: number; durationS: number | null; iterations: number | null; seed: number;
  projects: string[]; out: string | null; thinkMinMs: number; thinkMaxMs: number; burstEveryS: number; databaseUrl: string; project: string; nonce: string;
}

const usageText = "Usage: pnpm load:test -- --base-url <url> --project <uuid> [--project <uuid>] [--users 5] [--duration-s 180 | --iterations 100] [--seed 1] [--out run.json] [--think-min-ms 100] [--think-max-ms 600] [--burst-every-s 20]";

function parseOptions(argv: string[]): Options {
  const fail = (message: string): never => { throw new SetupError(`${message}\n${usageText}`); };
  const options: Omit<Options, "databaseUrl" | "project" | "nonce"> = { baseUrl: process.env.LOAD_TEST_BASE_URL ?? "", users: 5, durationS: null, iterations: null, seed: 1,
    projects: [], out: null, thinkMinMs: 100, thinkMaxMs: 600, burstEveryS: 20 };
  const args = argv.filter(value => value !== "--");
  const integer = (value: string, name: string, min: number) => {
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < min) fail(`${name} must be an integer >= ${min}.`);
    return parsed;
  };
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index]!, value = args[index + 1];
    const take = (): string => { index += 1; return value === undefined ? fail(`${flag} needs a value.`) : value; };
    switch (flag) {
      case "--base-url": options.baseUrl = take(); break;
      case "--users": options.users = integer(take(), flag, 1); break;
      case "--duration-s": options.durationS = integer(take(), flag, 1); break;
      case "--iterations": options.iterations = integer(take(), flag, 1); break;
      case "--seed": options.seed = integer(take(), flag, 0); break;
      case "--project": options.projects.push(take().toLowerCase()); break;
      case "--out": options.out = take(); break;
      case "--think-min-ms": options.thinkMinMs = integer(take(), flag, 0); break;
      case "--think-max-ms": options.thinkMaxMs = integer(take(), flag, 0); break;
      case "--burst-every-s": options.burstEveryS = integer(take(), flag, 0); break;
      default: fail(argumentLabel(flag));
    }
  }
  if (!options.baseUrl) fail("--base-url (or LOAD_TEST_BASE_URL) is required.");
  const urlProblem = baseUrlProblem(options.baseUrl);
  if (urlProblem) fail(urlProblem);
  if (!options.projects.length) fail("At least one --project is required (the first is the contended 'hot' project).");
  if (options.projects.some(id => !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id))) fail("--project must be a UUID.");
  if (new Set(options.projects).size !== options.projects.length) fail("--project values must be distinct.");
  if (options.durationS === null && options.iterations === null) options.durationS = 180;
  if (options.thinkMaxMs < options.thinkMinMs) fail("--think-max-ms must be >= --think-min-ms.");
  const composeProblem = composeProjectProblem(process.env.COMPOSE_PROJECT_NAME);
  if (composeProblem) fail(composeProblem);
  const databaseProblem = databaseUrlProblem(process.env.LOAD_TEST_DATABASE_URL);
  if (databaseProblem) fail(databaseProblem);
  const markerNonceProblem = nonceProblem(process.env.LOAD_TEST_NONCE);
  if (markerNonceProblem) fail(markerNonceProblem);
  return { ...options, databaseUrl: process.env.LOAD_TEST_DATABASE_URL!, project: process.env.COMPOSE_PROJECT_NAME!, nonce: process.env.LOAD_TEST_NONCE! };
}

interface HttpResult { status: number | null; json: unknown; text: string | null; ms: number }
interface Actor { key: string; name: string }
interface EditingItem { id: string; revisionId: string }
interface ProjectState { items: EditingItem[]; changeSetId: string | null; sequence: number }

function errorCode(json: unknown): string | null {
  const error = (json as { error?: { code?: unknown } } | null)?.error;
  return typeof error?.code === "string" ? error.code : null;
}
function isRetryable(json: unknown): boolean {
  return (json as { error?: { retryable?: unknown } } | null)?.error?.retryable === true;
}
const loadavg = () => readFileSync("/proc/loadavg", "utf8").trim().split(/\s+/).slice(0, 3).map(Number);

async function readCounters(client: Client, projectIds: string[]): Promise<ProjectCounters[]> {
  const { rows } = await client.query<{ id: string; change_sequence: string; receipts: string }>(`select p.id, p.change_sequence,
    (select count(*) from project_mutation_requests r where r.project_id = p.id) as receipts
    from projects p where p.id = any($1::uuid[]) order by p.id`, [projectIds]);
  return rows.map(row => ({ projectId: row.id, changeSequence: Number(row.change_sequence), receipts: Number(row.receipts) }));
}
async function readBaselines(client: Client, projectIds: string[]): Promise<StoredBaseline[]> {
  const { rows } = await client.query<{ id: string; project_id: string; snapshot_sequence: string }>(
    "select id, project_id, snapshot_sequence from baselines where project_id = any($1::uuid[])", [projectIds]);
  return rows.map(row => ({ id: row.id, projectId: row.project_id, snapshotSequence: Number(row.snapshot_sequence) }));
}

async function run(options: Options, clients: { client: Client; sampler: Client }, state: { sampling: boolean; burstTimer: NodeJS.Timeout | null }): Promise<number> {
  const { client, sampler } = clients;
  const origin = new URL(options.baseUrl).origin;
  const samples: RequestSample[] = [];
  const writes: WriteRecord[] = [];
  const baselineRecords: BaselineRecord[] = [];
  const errorCodes = new Map<string, number>();
  const hotProject = options.projects[0]!;
  let aborted = false;

  const http = async (route: string, path: string, init: { method?: string; body?: string; actor?: Actor; text?: boolean } = {}): Promise<HttpResult> => {
    const headers: Record<string, string> = { Origin: origin };
    if (init.body !== undefined) headers["Content-Type"] = "application/json";
    if (init.actor) { headers["X-ScopeSigma-Actor-Key"] = init.actor.key; headers["X-ScopeSigma-Actor-Name"] = encodeURIComponent(init.actor.name); }
    const start = performance.now();
    let status: number | null = null, json: unknown = null, text: string | null = null;
    try {
      // Never follow a redirect: a 3xx is an unexpected failure, not a different target.
      const response = await fetch(new URL(path, options.baseUrl), { method: init.method ?? "GET", headers, body: init.body, redirect: "manual", signal: AbortSignal.timeout(120_000) });
      status = response.status;
      const type = response.headers.get("content-type") ?? "";
      if (type.includes("application/json")) {
        text = await response.text();
        try { json = JSON.parse(text); } catch { json = null; }
        if (!init.text) text = null;
      } else {
        await response.arrayBuffer();
      }
    } catch { status = null; }
    const ms = performance.now() - start;
    samples.push({ route, status, ms });
    const code = errorCode(json);
    const key = status === null ? `${route} network` : status >= 300 ? `${route} ${status} ${code ?? "-"}` : null;
    if (key) errorCodes.set(key, (errorCodes.get(key) ?? 0) + 1);
    return { status, json, text, ms };
  };

  // Shared knowledge: baseline ids per project and the hot item.
  const baselineIds = new Map<string, string[]>();
  let hotItemId: string | null = null;
  const loadBaselines = async (projectId: string): Promise<void> => {
    const result = await http("GET /api/projects/[id]/baselines", `/api/projects/${projectId}/baselines`);
    const rows = (result.json as { baselines?: { id: string; snapshotSequence: number }[] } | null)?.baselines;
    if (Array.isArray(rows)) baselineIds.set(projectId, [...rows].sort((a, b) => a.snapshotSequence - b.snapshotSequence).map(row => row.id));
  };

  // Contention burst: every interval, all users re-read the hot item and edit it together.
  let burstEpoch = 0;
  // Only users arriving before release count as participants; late arrivals edit sequentially.
  const bursts = new Map<number, { count: number; released: boolean; release: () => void; promise: Promise<void> }>();
  let runningUsers = options.users;
  const burstBarrier = (epoch: number): Promise<void> => {
    let entry = bursts.get(epoch);
    if (!entry) {
      let resolve!: () => void;
      const promise = new Promise<void>(done => { resolve = done; });
      const created = { count: 0, released: false, release: () => { created.released = true; resolve(); }, promise };
      bursts.set(epoch, created);
      void sleep(3_000).then(() => created.release());
      entry = created;
    }
    if (entry.released) return entry.promise;
    entry.count += 1;
    if (entry.count >= runningUsers) entry.release();
    return entry.promise;
  };

  let writeCounter = 0;
  const changeSetIds = new Map<string, string>();

  const createUser = (index: number) => {
    const random = createRandom(deriveSeed(options.seed, index));
    const actor: Actor = { key: randomUUID(), name: `LT-user-${index + 1}` };
    const projectState = new Map<string, ProjectState>();
    let seenBurst = 0;
    const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;

    const refreshEditing = async (projectId: string): Promise<ProjectState | null> => {
      const result = await http("GET /api/projects/[id]/editing", `/api/projects/${projectId}/editing`);
      const snapshot = result.json as { sequence?: number; items?: { id: string; revisionId: string; values?: { parentScopeItemId?: string | null } }[] } | null;
      if (result.status !== 200 || !Array.isArray(snapshot?.items)) return projectState.get(projectId) ?? null;
      const items = snapshot.items.filter(item => item.values?.parentScopeItemId !== null).map(item => ({ id: item.id, revisionId: item.revisionId }));
      const next: ProjectState = { items, changeSetId: projectState.get(projectId)?.changeSetId ?? null, sequence: snapshot.sequence ?? 0 };
      projectState.set(projectId, next);
      if (projectId === hotProject && hotItemId === null && items.length) hotItemId = [...items].sort((a, b) => a.id.localeCompare(b.id))[Math.floor(items.length / 2)]!.id;
      return next;
    };

    /** One request-id chain: resend the same id and body on a retryable 503 or a network failure. */
    const writeChain = async (kind: WriteRecord["kind"], projectId: string, build: (requestId: string) => object): Promise<WriteRecord> => {
      const requestId = randomUUID();
      const record: WriteRecord = { requestId, kind, projectId, user: index, attempts: 0, statuses: [], outcome: "unknown", committedSequence: null, replayed: false, errorCode: null };
      writes.push(record);
      const body = JSON.stringify(build(requestId));
      for (;;) {
        record.attempts += 1;
        const result = await http(`POST /api/projects/[id]/editing ${kind}`, `/api/projects/${projectId}/editing`, { method: "POST", body, actor });
        record.statuses.push(result.status);
        record.errorCode = errorCode(result.json);
        if (shouldRetryWrite(result.status, isRetryable(result.json), record.attempts, 4)) { await sleep(100 * 2 ** (record.attempts - 1) + random() * 100); continue; }
        record.outcome = classifyWrite(result.status);
        if (record.outcome === "committed") {
          const committed = result.json as { committedSequence?: number; replayed?: boolean; entityId?: string } | null;
          record.committedSequence = typeof committed?.committedSequence === "number" ? committed.committedSequence : null;
          record.replayed = committed?.replayed === true;
          if (kind === "changeSet.create" && typeof committed?.entityId === "string") changeSetIds.set(requestId, committed.entityId);
        }
        return record;
      }
    };

    const ensureChangeSet = async (projectId: string): Promise<{ changeSetId: string | null; record: WriteRecord | null }> => {
      const current = projectState.get(projectId) ?? await refreshEditing(projectId);
      if (!current) return { changeSetId: null, record: null };
      if (current.changeSetId) return { changeSetId: current.changeSetId, record: null };
      const record = await writeChain("changeSet.create", projectId, requestId => ({ action: "changeSet.create", requestId, code: `LT-${index + 1}`,
        reasonCode: "OTHER", internalReason: `LT load test user ${index + 1}`, customerExplanation: null }));
      if (record.outcome === "committed") current.changeSetId = changeSetIds.get(record.requestId) ?? null;
      return { changeSetId: current.changeSetId, record };
    };

    /** Edit one scope item; on 409 re-read base revisions and retry with a new request id. */
    const reviseScope = async (projectId: string, chooseItem: (items: EditingItem[]) => EditingItem | undefined, fresh: boolean) => {
      const { changeSetId } = await ensureChangeSet(projectId);
      if (!changeSetId || aborted) return;
      let current = fresh ? await refreshEditing(projectId) : projectState.get(projectId) ?? null;
      for (let conflictAttempt = 0; conflictAttempt < 3 && current && !aborted; conflictAttempt += 1) {
        const item = chooseItem(current.items);
        if (!item) return;
        writeCounter += 1;
        const title = `LT-${writeCounter}`;
        const record = await writeChain("scope.revise", projectId, requestId => ({ action: "scope.revise", requestId, changeSetId,
          scopeItemId: item.id, baseRevisionId: item.revisionId, patch: { title } }));
        if (record.outcome === "committed") { await refreshEditing(projectId); return; }
        if (record.outcome !== "conflict") return;
        current = await refreshEditing(projectId);
      }
    };

    /** Baselines carry no request id, so a lost response is never retried; it stays unknown. */
    const createBaseline = async (projectId: string) => {
      for (let attempt = 0; attempt < 2 && !aborted; attempt += 1) {
        const preflight = await http("POST /api/projects/[id]/baselines/preflight", `/api/projects/${projectId}/baselines/preflight`, { method: "POST", body: "{}", actor });
        const result = preflight.json as { valid?: boolean; snapshotSequence?: number } | null;
        if (preflight.status !== 200 || result?.valid !== true || typeof result.snapshotSequence !== "number") return;
        const created = await http("POST /api/projects/[id]/baselines", `/api/projects/${projectId}/baselines`, { method: "POST", actor,
          body: JSON.stringify({ name: `LT-baseline-${index + 1}-${Date.now()}`, versionLabel: null, observedSequence: result.snapshotSequence }) });
        const body = created.json as { baselineId?: string; snapshotSequence?: number } | null;
        const outcome = classifyBaseline(created.status);
        baselineRecords.push({ projectId, user: index, status: created.status, outcome, baselineId: outcome === "created" ? body?.baselineId ?? null : null,
          snapshotSequence: outcome === "created" ? body?.snapshotSequence ?? null : null, observedSequence: result.snapshotSequence, errorCode: errorCode(created.json) });
        if (outcome !== "conflict") return;
      }
    };

    const reportQuery = (projectId: string) => {
      const ids = baselineIds.get(projectId) ?? [];
      return ids.length >= 2 ? `a=${ids[ids.length - 2]}&b=${ids[ids.length - 1]}` : null;
    };

    const perform = async (action: ActionKind) => {
      const projectId = action === "write.scope.revise.hot" ? hotProject : pick(options.projects);
      switch (action) {
        case "projects.list": await http("GET /api/projects", "/api/projects"); break;
        case "scope.snapshot": await http("GET /api/projects/[id]/scope", `/api/projects/${projectId}/scope`); break;
        case "scope.detail": {
          const current = projectState.get(projectId) ?? await refreshEditing(projectId);
          if (current?.items.length) await http("GET /api/projects/[id]/scope/[item]", `/api/projects/${projectId}/scope/${pick(current.items).id}?sequence=${current.sequence}`);
          break;
        }
        case "editing.snapshot": await refreshEditing(projectId); break;
        case "plan": await http("GET /api/projects/[id]/plan", `/api/projects/${projectId}/plan`); break;
        case "baselines.list": await loadBaselines(projectId); break;
        case "baselines.compare": case "report.html": case "report.xlsx": {
          if (!baselineIds.has(projectId)) await loadBaselines(projectId);
          const query = reportQuery(projectId);
          if (!query) break;
          if (action === "baselines.compare") await http("GET /api/projects/[id]/baselines/compare", `/api/projects/${projectId}/baselines/compare?${query}`);
          else if (action === "report.html") await http("GET /projects/[id]/baselines/report", `/projects/${projectId}/baselines/report?${query}`);
          else await http("GET /api/projects/[id]/baselines/report/xlsx", `/api/projects/${projectId}/baselines/report/xlsx?${query}`);
          break;
        }
        case "export": await http("GET /api/projects/[id]/export", `/api/projects/${projectId}/export`); break;
        case "refresh.preview": {
          const exported = await http("GET /api/projects/[id]/export", `/api/projects/${projectId}/export`, { text: true });
          if (exported.status === 200 && exported.text !== null) {
            await http("POST /api/projects/[id]/refresh/preview", `/api/projects/${projectId}/refresh/preview`, { method: "POST", actor, body: JSON.stringify({ content: exported.text }) });
          }
          break;
        }
        // A real client edits what it just loaded; only the hot item is edited from a possibly stale snapshot.
        case "write.scope.revise": await reviseScope(projectId, items => items.length ? pick(items) : undefined, true); break;
        case "write.scope.revise.hot": await reviseScope(hotProject, items => items.find(item => item.id === hotItemId), false); break;
        case "write.baseline": await createBaseline(projectId); break;
      }
    };

    const runLoop = async (deadline: number) => {
      try {
        for (let iteration = 0; !aborted && Date.now() < deadline && (options.iterations === null || iteration < options.iterations); iteration += 1) {
          if (burstEpoch > seenBurst) {
            seenBurst = burstEpoch;
            await ensureChangeSet(hotProject);
            await refreshEditing(hotProject);
            await burstBarrier(seenBurst);
            await reviseScope(hotProject, items => items.find(item => item.id === hotItemId), false);
          }
          await perform(pickWeighted(defaultActionWeights, random));
          await sleep(options.thinkMinMs + random() * (options.thinkMaxMs - options.thinkMinMs));
        }
      } finally { runningUsers -= 1; }
    };
    return { ensureChangeSet, runLoop };
  };

  // Setup (isolation already proven by the marker): inventory, health, identity, then a canary receipt consistency check.
  const before = await readCounters(client, options.projects);
  if (before.length !== options.projects.length) throw new SetupError("A --project id does not exist in the load-test database.");
  const baselinesBefore = await readBaselines(client, options.projects);
  const health = await http("GET /api/health", "/api/health");
  if (health.status !== 200) throw new SetupError(`Health check failed with status ${health.status ?? "network"}.`);
  // Read-only identity pre-check: HTTP target and database must hold the same projects at the same sequences.
  const httpList = await http("GET /api/projects", "/api/projects");
  const httpProjects = Array.isArray(httpList.json) ? (httpList.json as { id: string; changeSequence: number }[]).map(row => ({ id: row.id, changeSequence: Number(row.changeSequence) })) : null;
  if (httpList.status !== 200 || !httpProjects) throw new SetupError("Identity pre-check failed: the HTTP project list could not be read.");
  const targets: { projectId: string; httpSequence: number | null }[] = [];
  for (const projectId of options.projects) {
    const snapshot = await http("GET /api/projects/[id]/editing", `/api/projects/${projectId}/editing`);
    const sequence = (snapshot.json as { sequence?: unknown } | null)?.sequence;
    targets.push({ projectId, httpSequence: snapshot.status === 200 && typeof sequence === "number" ? sequence : null });
  }
  const dbProjects = (await client.query<{ id: string; change_sequence: string }>("select id, change_sequence from projects")).rows
    .map(row => ({ id: row.id, changeSequence: Number(row.change_sequence) }));
  const identity = identityProblems({ httpProjects, dbProjects, targets });
  if (identity.length) throw new SetupError(`HTTP target is not the reconciliation database (identity pre-check): ${identity.join("; ")}. No workload write was sent.`);
  // Binding, immediately before the first write: the HTTP target's addresses are connected to this database.
  const hostname = new URL(options.baseUrl).hostname;
  let addresses: string[] = [], connections = 0;
  if (!isLoopbackHost(hostname)) {
    try { addresses = (await lookup(hostname, { all: true })).map(entry => entry.address); } catch { addresses = []; }
    await http("GET /api/projects", "/api/projects");
    if (addresses.length) {
      const { rows: [bound] } = await client.query<{ connections: number }>(`select count(*)::int as connections from pg_stat_activity
        where datname = current_database() and client_addr = any($1::inet[]) and pid <> pg_backend_pid()`, [addresses]);
      connections = bound?.connections ?? 0;
    }
  }
  const binding = httpBindingProblem({ hostname, addresses, connections });
  if (binding) throw new SetupError(binding);
  const users = Array.from({ length: options.users }, (_, index) => createUser(index));
  const canary = await users[0]!.ensureChangeSet(hotProject);
  if (!canary.record || canary.record.outcome !== "committed") throw new SetupError("Canary write (changeSet.create) did not commit; the load was not started.");
  const canaryReceipt = await client.query("select 1 from project_mutation_requests where request_id = $1::uuid and project_id = $2::uuid", [canary.record.requestId, hotProject]);
  if (canaryReceipt.rowCount !== 1) {
    aborted = true;
    throw new SetupError("HTTP target is not the reconciliation database: the canary write's receipt is missing. No further writes were sent.");
  }

  const startedAt = Date.now();
  const deadline = options.durationS === null ? Number.POSITIVE_INFINITY : startedAt + options.durationS * 1000;
  const loadBefore = loadavg();
  const lockSamples: LockSample[] = [];
  let samplerErrors = 0;
  // Lock statistics are scoped to backends of the target database (pg_locks joined through pg_stat_activity).
  const samplerDone = (async () => {
    state.sampling = true;
    while (state.sampling) {
      try {
        const { rows } = await sampler.query<{ waiters: number; ungranted: number; max_wait_ms: number }>(`with target as (
            select pid, wait_event_type from pg_stat_activity where datname = current_database()
          ), waiting as (
            select l.waitstart from pg_locks l join target t on t.pid = l.pid where not l.granted
          ) select
            (select count(*) from target where wait_event_type = 'Lock')::int as waiters,
            (select count(*) from waiting)::int as ungranted,
            coalesce((select max(extract(epoch from clock_timestamp() - waitstart) * 1000) from waiting), 0)::float8 as max_wait_ms`);
        const row = rows[0]!;
        lockSamples.push({ waiters: row.waiters, ungranted: row.ungranted, maxWaitMs: row.max_wait_ms });
      } catch { samplerErrors += 1; }
      await sleep(250);
    }
  })();
  if (options.burstEveryS > 0) state.burstTimer = setInterval(() => { burstEpoch += 1; }, options.burstEveryS * 1000);

  await Promise.all(users.map(user => user.runLoop(deadline)));
  if (state.burstTimer) { clearInterval(state.burstTimer); state.burstTimer = null; }
  state.sampling = false;
  await samplerDone;
  const durationS = (Date.now() - startedAt) / 1000;
  const loadAfter = loadavg();

  const requestIds = writes.map(write => write.requestId);
  // All post-run reads share one snapshot.
  await client.query("begin isolation level repeatable read read only");
  const receiptRows = (await client.query<{ request_id: string; project_id: string; committed_sequence: string; command_type: string; result_entity_id: string | null }>(
    "select request_id, project_id, committed_sequence, command_type, result_entity_id from project_mutation_requests where request_id = any($1::uuid[])", [requestIds])).rows;
  const receipts = receiptRows.map(row => ({ requestId: row.request_id, projectId: row.project_id, committedSequence: Number(row.committed_sequence) }));
  // Stored effect of each receipt: the scope revision of that entity at that sequence, or the change set.
  const evidenced = (await client.query<{ request_id: string }>(`select r.request_id from project_mutation_requests r
    where r.request_id = any($1::uuid[]) and (
      (r.command_type = 'REVISE_SCOPE_ITEM' and exists (select 1 from scope_item_revisions s where s.project_id = r.project_id
        and s.scope_item_id = r.result_entity_id and s.project_sequence = r.committed_sequence))
      or (r.command_type = 'CREATE_CHANGE_SET' and exists (select 1 from change_sets c where c.project_id = r.project_id
        and c.id = r.result_entity_id and c.created_sequence = r.committed_sequence)))`, [requestIds])).rows.map(row => row.request_id);
  const after = await readCounters(client, options.projects);
  const audited: Record<string, number[]> = {};
  for (const row of before) {
    const { rows } = await client.query<{ project_sequence: string }>(
      "select distinct project_sequence from audit_events where project_id = $1::uuid and project_sequence > $2", [row.projectId, row.changeSequence]);
    audited[row.projectId] = rows.map(sequence => Number(sequence.project_sequence));
  }
  const baselinesAfter = await readBaselines(client, options.projects);
  await client.query("commit");
  const inventory: Record<string, string[]> = Object.fromEntries(options.projects.map(id => [id, baselinesBefore.filter(b => b.projectId === id).map(b => b.id)]));
  const reconciliation = reconcile({ writes, baselines: baselineRecords, receipts, before, after, auditedSequences: audited,
    evidencedRequestIds: evidenced, baselinesBefore: inventory, baselinesAfter });
  const burstParticipants = [...bursts.values()].map(entry => entry.count);
  const verdict = runVerdict({ samples, writes, baselines: baselineRecords, projects: options.projects, hotProject,
    burstParticipants, receiptRequestIds: receipts.map(receipt => receipt.requestId), reconciliationOk: reconciliation.ok });

  const routes = summarizeRoutes(samples);
  const total = samples.length;
  const count = (bucket: string) => samples.filter(sample => statusBucket(sample.status) === bucket).length;
  const outcomes: Record<string, number> = {};
  for (const write of writes) outcomes[write.outcome] = (outcomes[write.outcome] ?? 0) + 1;
  const writeRequests = samples.filter(sample => sample.route.startsWith("POST /api/projects/[id]/editing"));
  const report = {
    tool: "scopesigma-load-test", version: 2,
    config: { users: options.users, durationS: options.durationS, iterations: options.iterations, seed: options.seed, projects: options.projects,
      hotProject, hotItemId, thinkMs: [options.thinkMinMs, options.thinkMaxMs], burstEveryS: options.burstEveryS, weights: defaultActionWeights },
    canary: { requestId: canary.record.requestId, receiptFound: true },
    startedAt: new Date(startedAt).toISOString(), durationS: Math.round(durationS * 10) / 10,
    host: { loadavgBefore: loadBefore, loadavgAfter: loadAfter },
    overall: { requests: total, throughputPerS: Math.round((total / durationS) * 10) / 10, writeRequests: writeRequests.length,
      rate409: total ? count("409") / total : 0, rate503: total ? count("503") / total : 0,
      writeRate409: writeRequests.length ? writeRequests.filter(s => s.status === 409).length / writeRequests.length : 0,
      writeRate503: writeRequests.length ? writeRequests.filter(s => s.status === 503).length / writeRequests.length : 0,
      count3xx: count("3xx"), count5xx: count("5xx"), count503: count("503"), count422: count("422"), count4xx: count("4xx"), countNetwork: count("network"),
      transientRecovered: verdict.transientRecovered },
    bursts: summarizeBursts(burstParticipants),
    routes, errorCodes: Object.fromEntries([...errorCodes.entries()].sort()),
    locks: { ...summarizeLocks(lockSamples), samplerErrors },
    writes: { total: writes.length, outcomes, records: writes },
    baselines: baselineRecords,
    reconciliation,
    verdict,
  };
  if (options.out) writeFileSync(options.out, JSON.stringify(report, null, 2) + "\n");
  console.info(JSON.stringify({ durationS: report.durationS, overall: report.overall, bursts: report.bursts, locks: report.locks,
    writes: { total: writes.length, outcomes }, baselines: { created: reconciliation.baselinesCreated, unknown: reconciliation.baselinesUnknown },
    reconciliation: { ok: reconciliation.ok, intended: reconciliation.intended, committed: reconciliation.committed, refused: reconciliation.refused,
      unknown: reconciliation.unknown, duplicates: reconciliation.duplicates, lost: reconciliation.lost, phantom: reconciliation.phantom,
      missingRevision: reconciliation.missingRevision, sequenceIntervalOk: reconciliation.sequenceIntervalOk, problems: reconciliation.problems.slice(0, 20) },
    verdict }, null, 2));
  return verdict.exitCode;
}

async function main(): Promise<number> {
  const state: { sampling: boolean; burstTimer: NodeJS.Timeout | null } = { sampling: false, burstTimer: null };
  let client: Client | null = null, sampler: Client | null = null;
  try {
    // Validation runs before any network or database contact.
    const options = parseOptions(process.argv.slice(2));
    client = new Client({ connectionString: options.databaseUrl, application_name: "scopesigma-load-test-reconcile", connectionTimeoutMillis: 10_000 });
    sampler = new Client({ connectionString: options.databaseUrl, application_name: "scopesigma-load-test-locks", connectionTimeoutMillis: 10_000 });
    client.on("error", () => { /* surfaced by the next query */ });
    sampler.on("error", () => { /* counted as sampler errors */ });
    try { await client.connect(); await sampler.connect(); }
    catch { throw new SetupError("Could not connect to LOAD_TEST_DATABASE_URL."); }
    const { rows: [connected] } = await client.query<{ database: string; privileged: boolean }>(`select current_database() as database,
      (select rolsuper from pg_roles where rolname = current_user) or pg_has_role(current_user, 'pg_read_all_stats', 'MEMBER') as privileged`);
    if (connected?.database !== approvedDatabaseName(options.databaseUrl)) throw new SetupError("Connected database differs from the approved LOAD_TEST_DATABASE_URL name.");
    // One load test per database: a session advisory lock on the reconciliation client, held until it ends.
    const { rows: [lock] } = await client.query<{ locked: boolean }>("select pg_try_advisory_lock($1::bigint) as locked", [loadTestLockKey]);
    if (!lock?.locked) throw new SetupError("Another load test holds this database. No write was sent.");
    // The guard: before any HTTP request or write, this database must carry the launcher's single-use marker.
    const markerQuery = "select shobj_description(oid, 'pg_database') as comment from pg_database where datname = current_database()";
    const { rows: [marker] } = await client.query<{ comment: string | null }>(markerQuery);
    const markerProblem = isolationMarkerProblem(marker?.comment, options.project, options.nonce);
    if (markerProblem) throw new SetupError(`${markerProblem} No write was sent.`);
    // Single use: consume the marker before any HTTP request, so this nonce never authorises a second run.
    try {
      const { rows: [consume] } = await client.query<{ statement: string }>("select format('comment on database %I is null', current_database()) as statement");
      await client.query(consume!.statement);
      const { rows: [after] } = await client.query<{ comment: string | null }>(markerQuery);
      if (after?.comment !== null) throw new Error("marker remains");
    } catch { throw new SetupError("Could not consume the isolation marker (the role must own the database or be superuser); it may already be cleared on the proven task database. No workload write was sent."); }
    if (!connected.privileged) throw new SetupError("The LOAD_TEST_DATABASE_URL role needs superuser or pg_read_all_stats for lock sampling.");
    return await run(options, { client, sampler }, state);
  } catch (error) {
    console.error(error instanceof SetupError ? error.message : `Load test failed: ${error instanceof Error ? error.name : "error"}`);
    return 2;
  } finally {
    state.sampling = false;
    if (state.burstTimer) clearInterval(state.burstTimer);
    await client?.end().catch(() => undefined);
    await sampler?.end().catch(() => undefined);
  }
}

// Exit explicitly after cleanup so no open handle keeps the gate lock.
process.exit(await main());
