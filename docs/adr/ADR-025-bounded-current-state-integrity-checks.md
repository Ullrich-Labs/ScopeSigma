# ADR-025 — Bounded current-state integrity checks

**Status:** Accepted technical corrective work — 2026-09-30

## Evidence

M4A's 3,000-leaf synthetic PostgreSQL fixture spent more than seven minutes in
COMMIT. Deferred scope, estimate, and phase row triggers repeated whole-project
joins and recursive walks for every inserted stable row. This is a quadratic
validation path, not a rendering problem. The user authorized fixing review findings.

## Decision

Replace those function bodies in a new forward migration with checks anchored to
the affected stable row. Validate its exact current revision, lifecycle and sequence,
its parent, children, ancestor chain, and active estimate ownership. Scope changes
also check estimates owned by that scope. Check root uniqueness whenever an active
root is affected. Index revision parent placement for bounded child lookups.

All checks remain deferred to the final transaction candidate state. Every changed
stable row still runs its check; no session-variable bypass, mutable validation cache,
trigger disabling, or skipped validation is introduced. Immutable revisions, baseline
seals, project locks, and sequence protocols remain unchanged. Previous migrations
and accepted historical results are preserved.

## Verification

Run clean migrations, the full existing integrity suite, negative SQL cycle/ownership/
parent-lifecycle cases, and the 3,000-leaf fixture through the restricted application
role. Record fixture creation time and browser load/filter/drawer measurements.
M4A retains its human usability gate; this does not authorize later product features.
