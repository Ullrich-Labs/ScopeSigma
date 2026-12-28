# ADR-022 — Resolve shared legacy selection formulas

> Workbook-import operations and implementation requirements: **Superseded by ADR-089 (D-167)**, 2026-11-13. [Retirement decision](ADR-089-retire-legacy-workbook-import.md). Calculator behavior, historical evidence and stored-provenance compatibility remain in force.

**Status:** Accepted — 2026-08-28. Index-based resolution amended by
[ADR-054](ADR-054-legacy-importer-on-re-saved-and-original-workbooks.md) (D-108, 2026-11-01):
shared formulas are resolved through their master by content.

## Context

OOXML stores one anchor expression for a shared-formula range and leaves follower
`<f>` nodes text-empty with the same shared index. The accepted P column contains an
`AQ<row>` shared block and a `BN<row>` shared block. Treating the follower text as a
hard-coded blank would lose the actual dependency and misclassify the source behavior.

## Decision

`psp-xlsm/260722-v1` resolves the proven P-column shared indices to their row-relative
form before calculator/override classification. `AQ<row>` selects the calculated PERT
trace. `BN<row>` selects the phase sum and is retained as an explicit, visible
selection override. Unknown shared indices or formulas are blocking import errors.

The raw formula text, shared type, and shared index remain unchanged in the
authoritative-content fingerprint; resolution is a deterministic staging operation.

## Consequences

- Shared formula followers cannot masquerade as constants or blanks.
- Phase-sum selection provenance remains visible even when it numerically equals the
  calculator result.
- Future source layouts require a reviewed adapter version when shared ranges change.
