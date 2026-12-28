import { describe, expect, it } from "vitest";
import {
  approvedDatabaseName, argumentLabel, baseUrlProblem, classifyBaseline, composeProjectProblem, identityProblems, classifyWrite, createRandom, databaseUrlProblem, defaultActionWeights, deriveSeed, httpBindingProblem, isolationMarkerProblem, isLoopbackHost, nonceProblem, percentile, pickWeighted,
  reconcile, runVerdict, scheduleActions, shouldRetryWrite, statusBucket, summarizeBursts, summarizeLocks, summarizeRoutes,
  type BaselineRecord, type ProjectCounters, type ReconciliationInput, type RequestSample, type WriteRecord,
} from "./load-test-core";
import { LIVE_PROJECT } from "../verification/live-compose-project";

const project = "01a00000-0000-7000-8000-000000000001";
const other = "01a00000-0000-7000-8000-000000000002";
const write = (requestId: string, outcome: WriteRecord["outcome"], committedSequence: number | null = null, projectId = project,
  kind: WriteRecord["kind"] = "scope.revise", statuses?: (number | null)[]): WriteRecord =>
  ({ requestId, kind, projectId, user: 0, attempts: 1, statuses: statuses ?? [outcome === "committed" ? 200 : outcome === "conflict" ? 409 : null], outcome,
    committedSequence, replayed: false, errorCode: null });
const counters = (changeSequence: number, receipts: number, projectId = project): ProjectCounters => ({ projectId, changeSequence, receipts });
const baseline = (outcome: BaselineRecord["outcome"], baselineId: string | null, projectId = project, observedSequence = 10, snapshotSequence: number | null = outcome === "created" ? observedSequence : null): BaselineRecord =>
  ({ projectId, user: 0, status: outcome === "created" ? 200 : outcome === "conflict" ? 409 : null, outcome, baselineId, snapshotSequence, observedSequence, errorCode: null });

describe("load-test target guards", () => {
  it.each(["http://pilot:3000", "http://pilot:3000/", "http://app:3000", "http://127.0.0.1:3401", "http://localhost:3499", "http://[::1]:3400"])("accepts %s", url => {
    expect(baseUrlProblem(url)).toBeNull();
  });
  it.each([
    "https://scopesigma.example.internal", "http://scopesigma.example.internal", "https://pilot:3000", "http://127.0.0.1:3000", "http://localhost:3000",
    "http://127.0.0.1", "http://127.0.0.1:3500", "http://0.0.0.0:3401", "http://0:3401", "http://localhost.:3401", "http://pilot.:3000",
    "http://[::ffff:127.0.0.1]:3401", "http://0x7f000001:3401", "http://2130706433:3401", "http://192.168.1.10:3401",
    "http://user:pw@pilot:3000", "http://pilot:3000/api", "http://pilot:3000/?x=1", "not a url", "ftp://pilot",
  ])("refuses %s", url => {
    expect(baseUrlProblem(url)).toEqual(expect.any(String));
  });
  it("requires an isolated scopesigma-dev-* Compose project", () => {
    expect(composeProjectProblem("scopesigma-dev-t3-cc1d66b4")).toBeNull();
    for (const name of [undefined, "", LIVE_PROJECT, "scopesigma-local", "scopesigma-dev-", "Scopesigma-dev-x", "scopesigma-dev-x y"]) {
      expect(composeProjectProblem(name)).toEqual(expect.any(String));
    }
  });

  it("restricts the database URL scheme, host and query overrides", () => {
    expect(databaseUrlProblem("postgres://u:p@postgres:5432/scopesigma_restore_load")).toBeNull();
    expect(databaseUrlProblem("postgresql://u:p@127.0.0.1:5432/scopesigma_load_a")).toBeNull();
    expect(databaseUrlProblem("postgresql://u:p@postgres/scopesigma_restore_load?sslmode=disable")).toBeNull();
    for (const url of [
      "mysql://u:p@postgres/scopesigma_restore_load", "http://postgres/scopesigma_restore_load",
      "postgresql://u:p@postgres/scopesigma_restore_load?db=scopesigma", "postgresql://u:p@postgres/scopesigma_restore_load?database=scopesigma",
      "postgresql://u:p@postgres/scopesigma_restore_load?host=live-db", "postgresql://u:p@postgres/scopesigma_restore_load?HOSTADDR=10.0.0.1",
      "postgresql://u:p@postgres/scopesigma_restore_load?dbname=x", "postgresql://u:p@db.example.internal/scopesigma_restore_load",
      "postgresql://u:p@192.168.1.5/scopesigma_restore_load", "postgresql:///scopesigma_restore_load?host=/var/run/postgresql",
    ]) expect(databaseUrlProblem(url)).toEqual(expect.any(String));
    expect(approvedDatabaseName("postgresql://u:p@postgres/scopesigma_restore_load")).toBe("scopesigma_restore_load");
  });

  it("requires the launcher's 32-hex nonce", () => {
    expect(nonceProblem("0123456789abcdef0123456789abcdef")).toBeNull();
    for (const nonce of [undefined, "", "0123456789ABCDEF0123456789ABCDEF", "0123456789abcdef", "0123456789abcdef0123456789abcdeg", "0123456789abcdef0123456789abcdef0"]) {
      expect(nonceProblem(nonce)).toEqual(expect.any(String));
    }
  });

  it("requires the exact single-use isolation marker before any request", () => {
    const projectName = "scopesigma-dev-t3-abc", nonce = "0123456789abcdef0123456789abcdef";
    const marker = `scopesigma-load-test:${projectName}:${nonce}`;
    expect(isolationMarkerProblem(marker, projectName, nonce)).toBeNull();
    for (const comment of [undefined, null, "", `${marker} `, marker.toUpperCase(), `scopesigma-load-test:scopesigma-dev-other:${nonce}`,
      `scopesigma-load-test:${projectName}:fedcba9876543210fedcba9876543210`, `scopesigma-load-test:${projectName}:`]) {
      expect(isolationMarkerProblem(comment, projectName, nonce)).toEqual(expect.any(String));
    }
    // A malformed or missing nonce/project never matches, even with an equal comment.
    expect(isolationMarkerProblem(`scopesigma-load-test:${projectName}:abc`, projectName, "abc")).toEqual(expect.any(String));
    expect(isolationMarkerProblem("scopesigma-load-test::" + nonce, "", nonce)).toEqual(expect.any(String));
    expect(isolationMarkerProblem(`scopesigma-load-test:${projectName}:undefined`, projectName, undefined)).toEqual(expect.any(String));
    expect(isolationMarkerProblem(`scopesigma-load-test:${LIVE_PROJECT}:${nonce}`, LIVE_PROJECT, nonce)).toEqual(expect.any(String));
    // Never echoes the comment or nonce.
    expect(isolationMarkerProblem("x", projectName, nonce)).not.toContain(nonce);
  });

  it("names unknown arguments without their values", () => {
    expect(argumentLabel("--database-url=postgresql://user:secret@host/db")).toBe("Unknown argument --database-url.");
    expect(argumentLabel("postgresql://user:secret@host/db")).toBe("Unexpected positional argument.");
    expect(argumentLabel("--verbose")).toBe("Unknown argument --verbose.");
  });

  it("compares the HTTP and database project identities before any write", () => {
    const rows = [{ id: project, changeSequence: 10 }, { id: other, changeSequence: 4 }];
    expect(identityProblems({ httpProjects: rows, dbProjects: rows, targets: [{ projectId: project, httpSequence: 10 }] })).toEqual([]);
    expect(identityProblems({ httpProjects: rows.slice(0, 1), dbProjects: rows, targets: [] })).toHaveLength(1);
    expect(identityProblems({ httpProjects: rows, dbProjects: [rows[0]!, { id: other, changeSequence: 5 }], targets: [] })).toHaveLength(1);
    expect(identityProblems({ httpProjects: rows, dbProjects: rows, targets: [{ projectId: project, httpSequence: 11 }] })).toHaveLength(1);
    expect(identityProblems({ httpProjects: rows, dbProjects: rows, targets: [{ projectId: project, httpSequence: null }] })).toHaveLength(1);
    expect(identityProblems({ httpProjects: [...rows, rows[0]!], dbProjects: rows, targets: [] })).toHaveLength(1);
  });

  it("requires a restored/load database name and never echoes the URL", () => {
    expect(databaseUrlProblem(undefined)).toMatch(/required/);
    expect(databaseUrlProblem("postgresql://u:secret@postgres:5432/scopesigma_restore_load")).toBeNull();
    expect(databaseUrlProblem("postgresql://u:secret@postgres:5432/scopesigma_load_x")).toBeNull();
    for (const url of ["postgresql://u:secret@postgres:5432/scopesigma", "postgresql://u:secret@postgres:5432/postgres", "::bad::secret"]) {
      const problem = databaseUrlProblem(url);
      expect(problem).toEqual(expect.any(String));
      expect(problem).not.toContain("secret");
    }
  });
});

describe("load-test HTTP-to-database binding", () => {
  it("requires a connection from the HTTP target's addresses to the marked database", () => {
    expect(httpBindingProblem({ hostname: "pilot", addresses: ["172.18.0.4"], connections: 2 })).toBeNull();
    expect(httpBindingProblem({ hostname: "pilot", addresses: ["172.18.0.4"], connections: 0 })).toBe("HTTP target is not connected to the marked database; no workload write was sent.");
    expect(httpBindingProblem({ hostname: "pilot", addresses: [], connections: 3 })).toEqual(expect.any(String));
    expect(httpBindingProblem({ hostname: "pilot", addresses: ["172.18.0.4"], connections: Number.NaN })).toEqual(expect.any(String));
  });
  it("skips only loopback base URLs", () => {
    expect(httpBindingProblem({ hostname: "127.0.0.1", addresses: [], connections: 0 })).toBeNull();
    expect(httpBindingProblem({ hostname: "[::1]", addresses: [], connections: 0 })).toBeNull();
    expect(isLoopbackHost("localhost")).toBe(true);
    expect(isLoopbackHost("pilot")).toBe(false);
  });
});

describe("load-test seeded scheduling", () => {
  it("is reproducible for a fixed seed and differs across derived user seeds", () => {
    expect(scheduleActions(42, 50)).toEqual(scheduleActions(42, 50));
    expect(scheduleActions(deriveSeed(42, 0), 50)).not.toEqual(scheduleActions(deriveSeed(42, 1), 50));
    const random = createRandom(7);
    for (let index = 0; index < 1_000; index += 1) { const value = random(); expect(value).toBeGreaterThanOrEqual(0); expect(value).toBeLessThan(1); }
  });

  it("follows the weights and never picks a zero-weight action", () => {
    const schedule = scheduleActions(3, 5_000, { ...defaultActionWeights, "write.baseline": 0 });
    expect(schedule).not.toContain("write.baseline");
    const writes = schedule.filter(action => action.startsWith("write.")).length / schedule.length;
    expect(writes).toBeGreaterThan(0.15);
    expect(writes).toBeLessThan(0.3);
    expect(() => pickWeighted({ a: 0 }, Math.random)).toThrow();
  });
});

describe("load-test statistics", () => {
  it("uses nearest-rank percentiles", () => {
    expect(percentile([], 95)).toBe(0);
    expect(percentile([5, 1, 4, 2, 3], 50)).toBe(3);
    expect(percentile(Array.from({ length: 100 }, (_, i) => i + 1), 95)).toBe(95);
    expect(percentile([7], 99)).toBe(7);
  });

  it("buckets statuses and summarizes per route with expected 409/422 outside the error rate", () => {
    expect([200, 204, 302, 409, 422, 503, 500, 404, null].map(statusBucket)).toEqual(["2xx", "2xx", "3xx", "409", "422", "503", "5xx", "4xx", "network"]);
    const [summary] = summarizeRoutes([
      { route: "POST x", status: 200, ms: 10 }, { route: "POST x", status: 409, ms: 20 },
      { route: "POST x", status: 503, ms: 30 }, { route: "POST x", status: 500, ms: 40 },
    ]);
    expect(summary).toMatchObject({ route: "POST x", n: 4, p50: 20, p95: 40, max: 40, errorRate: 0.5,
      statusCounts: { "2xx": 1, "3xx": 0, "409": 1, "503": 1, "5xx": 1, "422": 0, "4xx": 0, network: 0 } });
    expect(summarizeLocks([{ waiters: 0, ungranted: 0, maxWaitMs: 0 }, { waiters: 3, ungranted: 4, maxWaitMs: 812.34 }]))
      .toEqual({ samples: 2, samplesWithWaiters: 1, maxWaiters: 3, maxUngranted: 4, maxWaitMs: 812.3, p95Waiters: 3 });
    expect(summarizeBursts([5, 3, 4])).toEqual({ bursts: 3, minParticipants: 3, avgParticipants: 4 });
    expect(summarizeBursts([])).toEqual({ bursts: 0, minParticipants: 0, avgParticipants: 0 });
  });

  it("summarizes 200k samples without spreading them into call arguments", () => {
    const many = Array.from({ length: 200_000 }, (_, index) => ({ route: "GET x", status: 200, ms: index % 1000 }));
    expect(summarizeRoutes(many)[0]).toMatchObject({ n: 200_000, max: 999 });
    expect(summarizeLocks(Array.from({ length: 200_000 }, (_, index) => ({ waiters: index % 7, ungranted: 0, maxWaitMs: index })))).toMatchObject({ maxWaiters: 6, maxWaitMs: 199_999 });
    expect(summarizeBursts(Array.from({ length: 200_000 }, (_, index) => 2 + (index % 3)))).toMatchObject({ minParticipants: 2 });
  });

  it("classifies write and baseline outcomes; ambiguous results are unknown, never refused", () => {
    expect(classifyWrite(200)).toBe("committed");
    expect(classifyWrite(409)).toBe("conflict");
    expect(classifyWrite(422)).toBe("validation");
    expect(classifyWrite(503)).toBe("unknown");
    expect(classifyWrite(500)).toBe("unknown");
    expect(classifyWrite(null)).toBe("unknown");
    expect(classifyWrite(403)).toBe("error");
    expect(classifyWrite(302)).toBe("error");
    expect([200, 409, 503, null, 422].map(classifyBaseline)).toEqual(["created", "conflict", "unknown", "unknown", "error"]);
  });

  it("retries a retryable 503 or a network failure with the same request id, within limits", () => {
    expect(shouldRetryWrite(503, true, 1, 4)).toBe(true);
    expect(shouldRetryWrite(null, false, 4, 4)).toBe(true);
    expect(shouldRetryWrite(null, false, 5, 4)).toBe(false);
    expect(shouldRetryWrite(503, false, 1, 4)).toBe(false);
    expect(shouldRetryWrite(409, false, 1, 4)).toBe(false);
    expect(shouldRetryWrite(500, true, 1, 4)).toBe(false);
  });
});

describe("load-test reconciliation", () => {
  const input = (overrides: Partial<ReconciliationInput>): ReconciliationInput => ({
    writes: [], baselines: [], receipts: [], before: [counters(10, 5)], after: [counters(10, 5)], auditedSequences: { [project]: [11, 12] },
    evidencedRequestIds: [], baselinesBefore: { [project]: ["old"] }, baselinesAfter: [{ id: "old", projectId: project, snapshotSequence: 3 }], ...overrides,
  });

  it("accepts one evidenced receipt per committed write in an exact sequence interval and none for refused writes", () => {
    const result = reconcile(input({ writes: [write("r1", "committed", 11), write("r2", "conflict"), write("r3", "committed", 12)],
      receipts: [{ requestId: "r1", projectId: project, committedSequence: 11 }, { requestId: "r3", projectId: project, committedSequence: 12 }],
      evidencedRequestIds: ["r1", "r3"], after: [counters(12, 7)] }));
    expect(result).toMatchObject({ ok: true, intended: 3, committed: 2, refused: 1, duplicates: 0, lost: 0, phantom: 0, missingRevision: 0, sequenceIntervalOk: true, problems: [] });
  });

  it("flags lost, phantom, duplicate, unaudited and unevidenced commits and a delta from another writer", () => {
    const result = reconcile(input({ auditedSequences: { [project]: [11] },
      writes: [write("lost", "committed", 11), write("phantom", "conflict"), write("dup", "committed", 12), write("dup2", "committed", 12)],
      receipts: [{ requestId: "phantom", projectId: project, committedSequence: 13 }, { requestId: "dup", projectId: project, committedSequence: 12 },
        { requestId: "dup2", projectId: project, committedSequence: 12 }],
      evidencedRequestIds: ["dup"], before: [counters(10, 0)], after: [counters(14, 3)] }));
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({ lost: 1, phantom: 1, duplicates: 1, missingAudit: 1, missingRevision: 1, sequenceIntervalOk: false });
    expect(result.projects[0]).toMatchObject({ sequenceDelta: 4, receiptDelta: 3, committedWrites: 2, intervalOk: false, ok: false });
  });

  it("requires the sequence interval to have no gap even when counts match", () => {
    const result = reconcile(input({ writes: [write("a", "committed", 11), write("b", "committed", 13)],
      receipts: [{ requestId: "a", projectId: project, committedSequence: 11 }, { requestId: "b", projectId: project, committedSequence: 13 }],
      evidencedRequestIds: ["a", "b"], auditedSequences: { [project]: [11, 13] }, after: [counters(12, 7)] }));
    expect(result).toMatchObject({ ok: false, sequenceIntervalOk: false, sequenceMismatches: 0 });
  });

  it("resolves an unknown outcome by its receipt but rejects a receipt in a different project", () => {
    const unknown = write("u1", "unknown", null, other, "scope.revise", [503, 503, 503, 503, 503]);
    const ok = reconcile(input({ writes: [unknown], receipts: [{ requestId: "u1", projectId: other, committedSequence: 4 }], evidencedRequestIds: ["u1"],
      before: [counters(3, 1, other)], after: [counters(4, 2, other)], auditedSequences: { [other]: [4] }, baselinesBefore: {}, baselinesAfter: [] }));
    expect(ok).toMatchObject({ ok: true, unknown: 1, unknownCommitted: 1, projectMismatches: 0 });
    const mismatch = reconcile(input({ writes: [unknown], receipts: [{ requestId: "u1", projectId: project, committedSequence: 11 }], evidencedRequestIds: ["u1"],
      before: [counters(10, 5), counters(3, 1, other)], after: [counters(11, 6), counters(3, 1, other)], baselinesBefore: {}, baselinesAfter: [] }));
    expect(mismatch).toMatchObject({ ok: false, projectMismatches: 1 });
    const unanswered = reconcile(input({ writes: [write("u2", "unknown")] }));
    expect(unanswered).toMatchObject({ ok: true, unknown: 1, unknownCommitted: 0 });
  });

  it("checks baselines against the pre-run inventory, matching unknown outcomes by observed sequence", () => {
    const after = (ids: string[], snapshot = 10) => [{ id: "old", projectId: project, snapshotSequence: 3 }, ...ids.map(id => ({ id, projectId: project, snapshotSequence: snapshot }))];
    expect(reconcile(input({ baselines: [baseline("created", "b1"), baseline("unknown", null), baseline("conflict", null)], baselinesAfter: after(["b1", "b2"]) })))
      .toMatchObject({ ok: true, baselinesCreated: 1, baselinesUnknown: 1, baselinesUnknownMatched: 1, baselinesNew: 2 });
    expect(reconcile(input({ baselines: [baseline("created", "b1"), baseline("unknown", null)], baselinesAfter: after(["b1"]) }))).toMatchObject({ ok: true });
    expect(reconcile(input({ baselines: [baseline("created", "b1")], baselinesAfter: after(["b1", "b2"]) }))).toMatchObject({ ok: false, baselinesUnexplained: 1 });
    expect(reconcile(input({ baselines: [baseline("created", "old")], baselinesAfter: after([]) }))).toMatchObject({ ok: false, baselinesMissing: 1 });
    expect(reconcile(input({ baselines: [baseline("created", "b9", other)], baselinesAfter: after([]) }))).toMatchObject({ ok: false, baselinesMissing: 1 });
    // An unknown outcome only explains a new baseline at the sequence that request observed.
    expect(reconcile(input({ baselines: [baseline("unknown", null, project, 9)], baselinesAfter: after(["b2"]) }))).toMatchObject({ ok: false, baselinesUnexplained: 1 });
  });

  it("rejects a baseline stored at a different sequence than observed and returned (false pass 1)", () => {
    const stored = [{ id: "old", projectId: project, snapshotSequence: 3 }, { id: "b1", projectId: project, snapshotSequence: 9 }];
    expect(reconcile(input({ baselines: [baseline("created", "b1", project, 10, 10)], baselinesAfter: stored, after: [counters(10, 5)] })))
      .toMatchObject({ ok: false, baselinesMismatched: 1 });
    const returned = [{ id: "old", projectId: project, snapshotSequence: 3 }, { id: "b1", projectId: project, snapshotSequence: 10 }];
    expect(reconcile(input({ baselines: [baseline("created", "b1", project, 9, 10)], baselinesAfter: returned }))).toMatchObject({ ok: false, baselinesMismatched: 1 });
  });

  it("rejects the same baseline id returned twice (false pass 2)", () => {
    const stored = [{ id: "old", projectId: project, snapshotSequence: 3 }, { id: "b1", projectId: project, snapshotSequence: 10 }];
    expect(reconcile(input({ baselines: [baseline("created", "b1"), baseline("created", "b1")], baselinesAfter: stored })))
      .toMatchObject({ ok: false, baselinesDuplicate: 1 });
  });
});

describe("load-test run verdict", () => {
  const edit = "POST /api/projects/[id]/editing scope.revise";
  const clean = {
    samples: [{ route: edit, status: 200, ms: 1 }, { route: edit, status: 409, ms: 1 }, { route: "POST /api/projects/[id]/baselines", status: 409, ms: 1 }] as RequestSample[],
    writes: [write("a", "committed", 11), write("b", "conflict"), write("c", "committed", 3, other)], baselines: [baseline("conflict", null)],
    projects: [project, other], hotProject: project, burstParticipants: [5, 5], receiptRequestIds: ["a", "c"] as string[], reconciliationOk: true,
  };
  it("passes a clean run and counts recovered transients without failing", () => {
    expect(runVerdict(clean)).toEqual({ exitCode: 0, reasons: [], transientRecovered: 0 });
    const recovered = runVerdict({ ...clean, samples: [...clean.samples, { route: edit, status: 503, ms: 1 }, { route: edit, status: null, ms: 1 }],
      writes: [write("a", "committed", 11, project, "scope.revise", [503, null, 200]), ...clean.writes.slice(1)] });
    expect(recovered).toMatchObject({ exitCode: 0, transientRecovered: 2 });
  });
  it.each([
    ["an unrecovered 503 on a read", { samples: [...clean.samples, { route: "GET /api/projects", status: 503, ms: 1 }] }],
    ["a 500", { samples: [...clean.samples, { route: "GET /api/projects", status: 500, ms: 1 }] }],
    ["a redirect", { samples: [...clean.samples, { route: "GET /api/projects", status: 307, ms: 1 }] }],
    ["a 409 on a read", { samples: [...clean.samples, { route: "GET /api/projects", status: 409, ms: 1 }] }],
    ["a 422", { samples: [...clean.samples, { route: edit, status: 422, ms: 1 }] }],
    ["an unknown write", { writes: [...clean.writes, write("u", "unknown")] }],
    ["a validation write", { writes: [...clean.writes, write("v", "validation")] }],
    ["an unknown baseline", { baselines: [baseline("unknown", null)] }],
    ["no writes", { writes: [] }],
    ["a project without a committed edit", { projects: [project, other, "01a00000-0000-7000-8000-000000000003"] }],
    ["bursts without a hot 409", { writes: clean.writes.filter(w => w.outcome !== "conflict") }],
    ["a receipt-resolved unknown write", { writes: [...clean.writes, write("u", "unknown")], receiptRequestIds: ["a", "c", "u"] }],
  ])("fails with exit 3 for %s", (_label, overrides) => {
    const verdict = runVerdict({ ...clean, ...overrides });
    expect(verdict.exitCode).toBe(3);
    expect(verdict.reasons.length).toBeGreaterThan(0);
  });
  it("returns exit 1 for a reconciliation mismatch", () => {
    expect(runVerdict({ ...clean, reconciliationOk: false })).toMatchObject({ exitCode: 1 });
    expect(runVerdict({ ...clean, burstParticipants: [], writes: clean.writes.filter(w => w.outcome !== "conflict") }).exitCode).toBe(0);
  });
  it("expects a hot 409 only when a burst had at least two participants", () => {
    const noConflict = clean.writes.filter(w => w.outcome !== "conflict");
    expect(runVerdict({ ...clean, burstParticipants: [1, 1], writes: noConflict }).exitCode).toBe(0);
    expect(runVerdict({ ...clean, burstParticipants: [1, 2], writes: noConflict }).exitCode).toBe(3);
  });
  it("separates receipt-resolved unknown writes from unresolved ones", () => {
    const resolved = runVerdict({ ...clean, writes: [...clean.writes, write("u", "unknown")], receiptRequestIds: ["a", "c", "u"] });
    expect(resolved.reasons).toEqual(["1 write(s) without a client answer, resolved by receipt"]);
    const open = runVerdict({ ...clean, writes: [...clean.writes, write("u", "unknown")] });
    expect(open.reasons).toEqual(["1 unresolved write(s)"]);
  });
});
