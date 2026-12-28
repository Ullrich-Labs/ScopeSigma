# ADR-023 — M3 corrective integrity and calculation contract

> Workbook-import operations and implementation requirements: **Superseded by ADR-089 (D-167)**, 2026-11-13. [Retirement decision](ADR-089-retire-legacy-workbook-import.md). Calculator behavior, historical evidence and stored-provenance compatibility remain in force.

**Status:** Accepted technical corrective work — 2026-09-30

## Context

The final review reproduced late inserts into revision-owned associations and baseline
memberships, a component serialization residual, and loss of calculator input precision.
The user requested implementation of the review corrections. Existing published history
and accepted Excel formulas must remain unchanged.

## Decision

- Add a migration that permits revision-owned associations only while the owning
  revision's project sequence is pending. Freeze baseline memberships with an immutable
  database seal inserted by a deferred whole-project membership check at creation.
- Validate baseline members against the latest revision at the snapshot sequence,
  including lifecycle and hierarchy/estimate/phase closure. The seal is internal
  integrity metadata; it is not an approval, waiver, or new baseline lifecycle.
- Preserve the original `260722-v1` calculator implementations and published definitions.
  New calculations use `260722-v2` with explicit model-specific six-decimal input
  validation and stored-component reconciliation. Legacy business formulas and issued
  expected/quoted totals do not change. Serialization residuals are recorded separately
  in the named rounding component's trace.
- Bind managed calculator definitions and lookup entries to the actual versioned
  implementation, input schema, component manifest, and rounding manifest. Unknown
  definitions are not an executable formula language.
- The missing source hierarchy is handled by a source-bound, editable placement
  proposal. Pure groups may be proposed from usable display-code paths; uncertain rows
  remain explicitly unresolved. A deliberate reviewed mapping is required for commit.
  Every positive source estimate remains on exactly one leaf. No missing business
  hierarchy or parent rollup is guessed.
- Operator import remains first-import-only and requires the exact reviewed preview,
  mappings, source fingerprints, observed sequence, and request ID. The real workbook
  is never automatically imported during verification.
- Application database credentials are separated from provisioning/migration credentials.

## Consequences

These corrections enforce existing V0 guarantees. They do not authorize later UI
milestones, change the legacy formula method, infer FTE from owners, or supply human
mapping/financial acceptance. M3 remains subject to its explicit acceptance gate.
