# ADR-036 — BP2 current-pointer and baseline-summary consistency

Status: user-authorized BP2 implementation, 2026-10-04; live deployment and human acceptance pending.

Status note 2026-11-02 (records tidy): migration 0010 is applied on live (migrations `0000`–`0018`);
the 2026-10-04 "live deployment pending" above is historical; a separate human acceptance
of BP2 is not recorded. Later changes: F-14 amendment
(2026-11-01) and the maintenance corrections for migrations 0017 and 0018 below.

## Evidence and scope

ULL-6 SE-01/02 and its Lead review identified current-pointer rewinds and inconsistent baseline summaries. ULL-17 reproduces scope/estimate/phase rewinds, a committed new revision without pointer advancement, and a baseline committed between list queries returning zero aggregates. The late-import rollback gap SE-03 receives a regression; existing transaction behavior already passes it.

## Decision

- Migration 0010 adds deferred final-state checks to stable entities and revision inserts for scopes, estimates and phases. Each pointer must equal its entity's greatest project-sequence revision. Existing identity, sequence, lifecycle, immutable history and baseline guards remain unchanged. Updates retaining the actual latest pointer are allowed. Revision insertion and pointer advancement may occur in either order within a valid transaction.
- The migration checks existing pointers under writer-blocking locks and refuses inconsistent data. It never repairs pointers or rewrites history automatically. A failed precheck requires separately reviewed remediation.
- Baseline listing uses one read-only REPEATABLE READ transaction for project metadata, rows and aggregates. Concurrent commits become visible together on the next listing. Write and baseline-creation protocols stay READ COMMITTED with the existing project lock.
- Add deterministic application-role regressions, immutable-baseline/no-change comparisons, and a test-only late import failure after staging, followed by successful retry/replay. No product failure-injection hook is introduced.

This enforces existing V0 consistency requirements. It does not change formulas, attribution, APIs, lifecycle, authentication, networking or baseline membership. No historical migration is edited. The BP1 Host candidate and existing Dell next.config change remain separate and are not included in this branch. D-068/ADR-035 are reserved by that separate candidate; BP2 uses D-069/ADR-036.

## Verification and deployment

Reproduce before fixing; run focused and applicable full suites on a fresh isolated PostgreSQL instance without protected mounts or published ports. Record results and limitations. Application-role rewinds and missing pointer advancement must roll back public rows. Legitimate mutations, baseline reconstruction and import replay must still work.

Live migration is not authorized. Preserve the migration precheck and existing deployment/acceptance process. Migration locks and additional deferred lookups are expected costs; existing composite revision-sequence uniqueness supports each latest-revision lookup.

References: [PostgreSQL 18 transaction isolation](https://www.postgresql.org/docs/18/transaction-iso.html), [deferred constraint triggers](https://www.postgresql.org/docs/18/sql-createtrigger.html).

## Verification correction authorized 2026-10-04

The user requested fixes for failing checks before deciding on deployment.
Sampled PostgreSQL plans prove that stale small-table statistics select project-only
secondary-index scans for exact identity lookups, discarding thousands of rows per
trigger/FK check. The unchanged base has the same failure. A rolled-back experiment
shows that non-unique `(project_id,id)` access paths select both exact index conditions
and reduce representative lookups from 36-61 buffers to three.

Migration 0011 adds those access paths to scope items/revisions and estimates/revisions.
Their overlap with unique indexes is intentional: with these statistics PostgreSQL
costs the non-unique paths differently and selects exact lookups. Existing indexes,
unique constraints, FKs, deferred timing and all data remain unchanged.
The trade-off is four additional indexes with storage/write overhead. A maintenance
window is required to build them before switching the application.

Import writes use typed batches of at most 250 records and flush estimate groups
after 100 estimates, preserving dependency order, row triggers and the original
transaction. Formulas, input validation and atomic rollback/replay remain unchanged.
The original 60-second regression and 15-second COMMIT assertions are retained.

Baseline reads normally own a read-only REPEATABLE READ transaction. Recovery explicitly
retains its already-owned snapshot, checks isolation/read-only settings and never starts
or commits another transaction. A regression proves the exported snapshot remains usable
after full manifest capture; another refuses caller mode without the required transaction.
Each BP2 test file starts with its own synthetic fixture, excluding previous large
fixtures from this correctness test. Live deployment and human acceptance stay pending.

Fresh-import plans can still select equally costed project scans inside trigger
functions. Four guards (current scope, current estimate, latest pointer and pending
association owner) therefore bound exact primary-key reads in `OFFSET 0` subqueries
before applying their unchanged project/ownership predicates. All original conditions,
recursion, errors, triggers and deferred timing remain active. No planner switch,
integrity bypass or timeout relaxation is introduced.

The latest-pointer guard compares the stable pointer directly with the newest revision
in one SQL statement per event. The existing entity/sequence unique key supplies a
backward `LIMIT 1` lookup (three buffers in the measured stale-statistics fixture),
eliminating repeated per-event pointer-revision and newer-revision planning. This is
the same latest-ID invariant, including refusal of missing/wrong/older pointers.


Backup responsiveness is also covered by the user's failure-correction request.
Browser diagnostics measured 6.7-6.9 seconds without an event-loop turn while backup
manifest generation computed five comparison/report fingerprints consecutively.
Yield to the Node event loop between complete reports; retain the same read-only
snapshot, report order, calculations and hashes. Real-download browser tests probe
health concurrently and require each response within the existing five-second UI
expectation window. This is bounded cooperative scheduling, not a new worker service.

**Amended 2026-11-01 (F-14, see below).** Yielding between reports left single reports and
snapshot fingerprints of up to about 0.9 s contiguous; the diagnostics now run in a
capture-scoped worker thread and the browser bound is 500 ms.

## Maintenance correction 2026-11-01 (W2-M, migration 0017)

Approved by the W2-M task orchestrator as integrity-equivalent maintenance (no product
scope, invariant, live-data or destructive change; the overnight plan's ship rule
applies). It is not an amendment of ADR-056 decision 8, which stays index-only.

**Cause.** In the standing F-19 refresh check (3,000 work packages, forced custom plans,
stale statistics left by the full test suite) the deferred COMMIT took 14.0 s on a quiet
host, 14.6 s with another task's quality container running, and up to 17.0 s in other
tasks' contended gates, against 15 s. Profiling with
`pg_stat_statements`/`track_functions` showed two guard queries were the hot paths
(not redundant writes: each pointer is updated once and trigger event counts are fixed):

- the WORK_PACKAGE-leaf/active-child probe in `validate_current_scope_state`
  (1,900 calls, 818,900 buffers), and
- the estimate-owner enumeration in `validate_current_estimate_state` for scope-row
  updates (1,600 calls, 9,668,800 buffers).

Both chose the equally costed `(project_id, id)` index, filtering by parent/owner, instead
of `(project_id, parent_scope_item_id)` / `(project_id, scope_item_id)`. An index-only
attempt (new identity-leading indexes without query changes) was still ignored by the
planner and failed at 15.3 s.

**Correction.** Migration `0017_maintenance_deferred_lookups` fences the two
enumerations with `OFFSET 0` subqueries driven by the parent/owner identity, keeping the
project predicates outside, and adds the identity-leading indexes
`scope_item_revisions(parent_scope_item_id)` and `estimates(scope_item_id)`, so the fenced
probe does not depend on the number of projects (without them PostgreSQL 18 uses one skip
scan descent per project). Every predicate, current-pointer join, lifecycle and sequence
check, error message, SQLSTATE and trigger event is unchanged; no data is rewritten.
Direct SQL cases for active/retired children, parent retirement, historical and
same-transaction placement and retired estimates beside an active sibling pass against
the old and new definitions.

**Measured.** Hot-query buffers (fences only, before the indexes were added) 818,900 →
10,400 and 9,668,800 → about 17,500. Refresh
DB COMMIT forced-custom-stale 14.0/14.6 s → 8.2–8.4 s; normal unchanged at about 2.4–2.6 s;
3,000-item import forced-custom-stale 10.6/10.7 s → 9.0–9.4 s. With 21 populated projects
the fenced probes read 2 and 8 buffers, the same as the old queries. Full record:
maintenance review.

**Limit.** Budgets and the forced-custom-stale protocol are unchanged. The margin remains
statistics- and host-dependent; a failure of the standing check is a defect to investigate,
never a reason to rerun until green or to raise the limit. The BP2 upgrade test now
restores every function it replays from the installed definitions.

## Plan-mode correction 2026-11-02 (F-19 headroom, migration 0018)

Approved by the T2 task orchestrator under D-093 as integrity-equivalent maintenance (no
product scope, invariant, live-data or destructive change; day plan 2026-11-02 reserved 0018).

**Cause (measured in full-suite database state).** After 0017 the forced-custom-stale refresh
DB COMMIT was 8.3–8.4 s on a quiet host and 14–17 s in contended gates (15 s limit).
`pg_stat_statements` with `track_planning` showed that the deferred guard statements
executed in about 1.0 s in total but spent about 4.7 s planning (partial top-statement statistics;
pinning them cut the COMMIT by 5.6–5.7 s). Under
`plan_cache_mode=force_custom_plan` PL/pgSQL replans every guard statement for every queued
row event (about 59,000 plans, about 0.08 ms each), so the margin scaled with CPU contention
rather than with data. No guard query had a bad plan; buffers per
call were unchanged.

**Correction.** Migration `0018_generic_plans_for_row_guards` sets
`plan_cache_mode = force_generic_plan` on the nine deferred per-row validators that a
project mutation queues (`validate_current_scope_state`, `validate_current_estimate_state`,
`validate_latest_current_revision`, `validate_current_phase_state`,
`validate_scope_revision_sequence`, `validate_project_revision_committed_sequence`,
`validate_change_set_committed_sequence`, `validate_audit_event_committed_sequence`,
`validate_mutation_receipt_sequence`) and on the immediate `guard_pending_owned_insert`.
Their statements are exact identity or project-row lookups (fenced by `OFFSET 0` where
0011/0017 require it) plus index range reads bounded by one entity: the active-root count over
the project's root history, the children of one parent, the estimates of one owner and the
scope/phase ancestor walks (depth-bounded). Their cost grows with that entity's history or
depth, not with the looked-up values. On the measured fixtures generic planning kept the same
execution and buffer costs per call and removed the replanning overhead; this is a measured
result (plan trees were not compared), not a proof for every data shape. Plans
are cached per session and per trigger function/table combination and replanned after
invalidation (ANALYZE, DDL). Any statement later added to these functions inherits generic
planning and must be reviewed for that. `guard_pending_owned_insert` is the only immediate
guard included: it runs once per association row (about 30,000 calls in the refresh fixture,
about 3.5 s of planning in the write phase); other immediate guards ran at most 5,200 times
with about 0.1 s of planning or less each and are left on session planning. Bodies, triggers, deferral,
predicates, errors and SQLSTATEs are unchanged; no data is rewritten. The whole-baseline
seal and other set-based functions keep session planning. Image rollback across 0018 is
safe (older code is unaffected by function settings). A later `CREATE OR REPLACE` of one of
these functions must repeat the `SET` clause; `row-guard-plan-mode.integration.test.ts`
fails otherwise.

**Measured.** See the F-19 headroom record.

**Limit.** Budgets, workloads and the forced-custom-stale session setting are unchanged; the
test session still forces custom plans for application statements and every other function,
but these ten guards now always use generic plans (an explicit function-local override, the
same in production). Foreign-key checks remain per-row
internal plans (outside the COMMIT).

## Backup responsiveness correction 2026-11-01 (F-14)

Approved by the F-14 task orchestrator under D-093 as an integrity-equivalent correction of
review finding F-14 (no product scope, schema, backup-content, live-data or destructive change).

**Cause (measured).** A *Download backup* capture blocked the Node event loop for up to about
2.0 s (health latency 2,630/2,659 ms in the backup browser test, host shared with another gate).
The single longest blocks were the canonical fingerprint of the 3,000-item baseline snapshot
(820–919 ms), one `compareBaselines` (586–679 ms), one report render (256–289 ms) and the
change sort (141–153 ms). The yields between reports did not split these. File hashing is
streamed and `tar` is a child process; neither blocked.

**Correction.** Each capture starts one Node `worker_threads` worker (not a service: no queue,
port or process outside the request) that sorts changes, fingerprints each snapshot and computes
and renders the five comparisons. All database reads, including the baseline snapshot DTOs,
stay on the exporting `REPEATABLE READ` connection; only the fetched plain DTO is posted to the
worker. Session loss, worker errors, exit and a 120 s per-snapshot limit fail the capture, and
the worker is terminated in every path. `pnpm recovery:build-worker` compiles the worker's
sources with the existing TypeScript toolchain into the ignored `.recovery-worker/` (with the
installed decimal.js CommonJS file); image builds and `pnpm build/dev/test` run it, standalone
tracing includes it, and source-based runs refuse an artifact built from different sources.

**Compatibility.** Format 1, the canonical JSON and fingerprint code, report order and every
checksum are unchanged: old and new code captured byte-identical manifests in the same snapshot
transaction. Restore never runs the worker. Older backups and the recovery runbook are unchanged.

**Measured after.** Main event-loop delay maximum 95 ms; backup browser test health/read maxima
58–155 ms over about 10 s captures, now asserted below 500 ms with at least three overlapping
probes. Full record: F-14 record.
