# ADR-021 — Legacy blank-size positive estimate

**Status:** Accepted — 2026-08-28

## Context

The approved `BaseHours` and `PlanHours` formulas return zero when a size is blank. The
M1 narrative proposed allowing blank size only for structural/direct rows, but current
authoritative workbook evidence includes a standard calculated work package with a known
type, blank size, zero base/planning hours, and positive likely hours produced by explicit
overhead, documentation, and machine-test inputs. Its PERT-selected expected effort and
its quoted effort are positive as well.

## Decision

`legacy_psp/260722-v1` follows the proven named-formula behavior: blank size on a known
type resolves base and planning lookups to zero. Remaining explicit inputs are still
calculated normally. A nonblank unknown size remains an import error, and blank type
continues to resolve base hours to zero exactly as the source formula specifies.

## Consequences

- The issued row is reproduced without a hidden direct-value exception.
- Validation remains strict for unknown nonblank size keys.
- Calculation trace identifies the lookup resolution and all additive inputs.
