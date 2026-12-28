# ADR-029 — Bounded current-estimate validation

**Status:** Authorized implementation correction within M7 — 2026-10-03.

## Evidence

The M7 restored-database performance run imports 3,000 work packages cycling the
twelve maintained synthetic calculator fixtures. The transaction spends more than
two minutes at COMMIT with CPU activity and no lock wait. This occurs after the
small source projects have been analyzed. The prior direct-only browser seed does
not reproduce this combination of data and statistics.

A read-only EXPLAIN of migration 0006's `validate_current_estimate_state` query for
the new project estimates one row in each project-scoped relation. Its custom plan
scans all project scope rows against all project scope revisions and applies the
identity/current-revision predicates as join filters. Repeating this check for each
of 3,000 estimates can visit billions of pairs. The generic plan uses identity
lookups, but its estimated cost is higher, so relying on the planner switching to
that plan does not bound the work. On a committed small project the equivalent
guard completes in approximately 0.15 ms; that observation does not validate the
new-project case with thousands of uncommitted rows.

## Decision

Add a forward generated migration replacing only the deferred current-estimate
guard implementation. Resolve the affected estimate identities separately for its
estimate and scope-item trigger callers. For each identity, read its stable row,
exact current revision, owning scope row, exact scope revision and project sequence
using explicit point predicates. Retain the existing rejection conditions:

- the current estimate revision belongs to the same project, estimate and scope;
- its lifecycle matches the stable estimate and its sequence is not in the future;
- an active estimate belongs to an active `WORK_PACKAGE`;
- changing a scope item rechecks all its estimates, including retired ones.

Keep the deferred triggers, transaction protocol, isolation constraints and error
code/message unchanged. No cache, bypass flag, removed integrity condition or
calculator change is introduced. Existing history and migrations stay unchanged.
Add an index only if separate measurements show one is necessary; the initial fix
uses existing identity indexes.

## Verification and rollout

Use a newly created isolated verification database. Establish realistic small-table
statistics, then import 3,000 mixed work packages with custom planning forced and a
bounded statement timeout. Verify exact counts/results and assert malformed pointer,
lifecycle/sequence and active-owner states still fail at deferred validation. Run the
existing integrity suite and clean migrations before applying the reviewed migration
to the local database. The existing confidential backup remains retained. After
application, take a new backup and repeat independent recovery and performance
measurements against that schema version. Record actual timings; do not hide the
defect by increasing timeouts or changing global planner configuration.
