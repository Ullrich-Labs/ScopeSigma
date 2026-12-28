# ADR-030 — Bounded baseline parent closure

**Status:** Authorized M7 integrity performance correction — 2026-10-03.

## Evidence

After migration 0008, the normal-planner 3,000-work-package mixed import completes
in approximately 12 seconds. Its subsequent baseline remains active at COMMIT for
over 81 seconds without a lock wait. The only deferred baseline function is
`seal_complete_baseline`, which calls `assert_complete_baseline_membership`; the
individual latest-revision membership validators have already run before insertion.
Components and allocations are not queried by this deferred seal.

The failing COMMIT began at 10:56:28 UTC, while core/revision auto-analysis completed
at 10:56:45 UTC. A read-only EXPLAIN using the absent-project cardinality estimates
shows the remaining four-way scope closure query joining all project parent
memberships to all project scope revisions, then applying identity conditions as
join filters inside a repeated outer loop. This can visit billions of pairs when
small-table statistics underestimate the new project and baseline. An EXPLAIN after
the large project has been analyzed selects efficient identity lookups; a simple
rerun therefore does not establish that the stale-statistics defect is corrected.

## Decision

Add a forward migration that changes only root counting and scope-parent closure
inside the baseline completeness assertion. Iterate the captured scope memberships
once; read each exact revision by project/revision identity. Count parentless GROUP
roots. For every non-null parent identity, look up its membership using the baseline
composite primary key, then read that exact captured parent revision. Record missing
parents or non-GROUP parents and reject them after checking the root count, preserving
the existing root-error priority.

Retain the three exact latest expected-versus-actual membership FULL JOIN checks,
the migration 0007 materialized two-way work-package/estimate ownership comparison,
and phase hierarchy closure without changes. Preserve error codes/messages, deferred
sealing, immutable history, project isolation and all calculator behavior. No new
index, cache, integrity bypass or global planner setting is introduced.

## Verification

In the dedicated verification database only, temporarily prevent automatic analysis
of the relevant tables, analyze the small fixture, then import and baseline the
3,000-item mixed fixture under forced custom plans and a bounded statement timeout.
Restore those table options in a `finally` block. Record total import and COMMIT
timings separately. Negative cases stage otherwise exact latest memberships with
two roots, a missing captured parent, or a non-GROUP captured parent. Invoke the
assertion before rollback; no trigger or constraint is disabled.

Independent review, the full integrity/quality suite and a new backup/restore proof
precede final acceptance. Existing failed measurement targets and backups remain
retained. Apply no migration to a source or restored pilot database during focused
regression work; the coordinating task handles reviewed rollout.
