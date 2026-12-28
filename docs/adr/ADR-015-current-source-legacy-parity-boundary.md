# ADR-015 — Current-source legacy parity boundary

> Workbook-import operations and implementation requirements: **Superseded by ADR-089 (D-167)**, 2026-11-13. [Retirement decision](ADR-089-retire-legacy-workbook-import.md). Calculator behavior, historical evidence and stored-provenance compatibility remain in force.

**Status:** Accepted

Delivery-gate interpretation superseded by ADR-024 on 2026-09-30. This document
retains the historical legacy import/calculator boundary. The censored source no
longer governs the final product; original-source comparison is pending separately.

## Context

The supplied workbook contains several departmental PSP sheets, consolidated Power
Query outputs, pivots, and presentation-oriented analysis sheets. The team maintains
the accepted source in the legacy sheet `PSP IS-SW`. `PSP IS-SW Full` only unpivots
the phase columns, while `PSP Full` combines sources for shared pivots. Neither adds or
changes calculation data from the accepted source table.

The user requires exact parity for that source table first. Other source-sheet
calculation behavior is lower priority, and no historical workbook comparison is
required for V0. The product must still support immutable baselines and explain
feature-driven cost changes.

## Decision

- Exact legacy formula, import, phase, work-package, and project parity is scoped to
  the current workbook's `PSP IS-SW` Excel table named `WPs`.
- Its Power Query unpivot semantics are reproduced by the adapter, but
  `PSP IS-SW Full` and `PSP Full` are not imported or stored as parallel sources.
- Cross-source pivot sheets, `SW Phases summary`, and
  other analysis sheets are analysis examples. ScopeSigma provides equivalent
  analysis from normalized data, tags, dimensions, and baselines.
- Other source-sheet estimator profiles are deferred. Implementing them later requires
  separately approved evidence, calculator/lookup versions, and golden fixtures.
- V0 delta acceptance compares two coherent ScopeDelta baselines. The second state
  may be created by adding, retiring, or retagging features after the current source
  import; importing an earlier Excel issue is not a prerequisite.
- The legacy sheet name is recorded only as import provenance. Application-facing
  profile, lookup, phase, hierarchy, and report identifiers remain source-neutral.

## Consequences

- M1 and M3 have one deterministic source boundary and do not depend on the workbook's
  cross-source consolidation caches.
- ScopeDelta may claim exact parity only for the accepted `WPs` table, not for the
  entire workbook or the SWE category in consolidated pivots.
- The current source can create a trustworthy baseline when the user deliberately
  commits an import; it is never an automatic seed.
- Feature-cost questions are answered through stable work-package identity, tags,
  retirement, baseline comparison, and exact delta reconciliation.
- Future historical or additional source imports are additive adapter/profile work and
  do not alter existing published calculations.
