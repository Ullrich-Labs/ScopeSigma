# ADR-009 — Excel parity before improvement

> Workbook-import operations and implementation requirements: **Superseded by ADR-089 (D-167)**, 2026-11-13. [Retirement decision](ADR-089-retire-legacy-workbook-import.md). Calculator behavior, historical evidence and stored-provenance compatibility remain in force.

**Status:** Superseded for product delivery by ADR-024 (2026-09-30).

The historical legacy profile below remains reproducible. The censored workbook is
context; original non-censored comparison is separate evidence. New formula behavior
requires explicit versions and never rewrites historical results.

The existing Excel PSP is reproduced exactly before better estimation approaches are added. Source formulas, lookups, blank/zero behavior, overrides, phase transformations, and rounding are treated as evidence.

A legacy result that appears methodologically weak is preserved and labelled, not silently corrected.
