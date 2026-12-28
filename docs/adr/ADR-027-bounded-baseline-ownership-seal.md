# ADR-027 — Bounded baseline ownership validation

**Status:** Implementation correction within the authorized M6 verification scope — 2026-10-03

## Evidence

The complete M6 run passes all editing workflows but exposes a pre-existing
performance defect in the deferred baseline seal from migration 0004. A newly
created 3,000-work-package baseline spends over 90 seconds at COMMIT without waiting
for a lock. The additional small synthetic baselines cause statistics to be collected
while membership tables are small. A read-only query plan then estimates one row
for the new large baseline and repeatedly scans estimate membership/revisions inside
the correlated work-package ownership anti-join. The former M5 measurement was
approximately 3.25 seconds; increasing a browser timeout does not correct this defect.

## Decision

Add a forward migration that makes the baseline work-package/estimate completeness
check operate on explicitly materialized, project- and baseline-scoped ownership
sets. Compare those sets without repeating a full estimate membership scan for
every work package. Preserve every existing integrity condition and error behavior:
exact latest revision membership, active lifecycle, hierarchy closure, one root,
work-package estimate completeness, leaf ownership, project isolation, phase closure,
and immutable sealing at commit. Existing migrations and historical records remain
unchanged. No calculation or product rule changes.

Use generated migration metadata and committed SQL source. Verify on a clean
database and with malformed-baseline rollback cases, then rerun the 3,000-item
measurement and complete suite. Apply the new migration to the local runtime only
after its isolated verification passes. The pre-import database backup is retained.

## Consequences

M6 editing itself needs no new tables or calculator version, but delivery now includes
this integrity-performance migration discovered by its required regression checks.
This is a correction to the existing baseline implementation, not M7 release
hardening or permission to add a deferred feature. Report actual timings and any
remaining limits rather than claim an arbitrary performance guarantee.
