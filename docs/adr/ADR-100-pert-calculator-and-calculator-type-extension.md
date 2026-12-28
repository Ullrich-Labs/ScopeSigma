# ADR-100 — Built-in PERT calculator and adding calculator types

Status: Accepted by the owner on 2026-11-24 (D-191), after the post-presentation grilling session.
Extends [ADR-006](ADR-006-versioned-calculators.md) and [ADR-088](ADR-088-installation-wide-configured-calculators.md).
Milestone: *Post-pilot 1: Calculators*.

## Context

Configured calculators (ADR-088) support one fixed engine, `component-build-up-v1`. A three-point (PERT)
estimate does not fit that format, so it needs a new maintained engine, which ADR-088 decision 5 reserves for
its own decision. The owner also asked to make sure that adding calculators works end to end.

## Decision

1. **Authoring check.** Verify create, validate, publish and apply of a configured calculator end to end in the
   app and fix the gaps found. Document in the code and developer docs how a new maintained calculator type is
   added (engine, input schema, storage contract, replay, transfer admission, tests).
2. **PERT v1, built-in.** A maintained built-in calculator available in every project, like Direct Hours.
   Per work package: 1–20 lines, each with a free-text label and optimistic (O), most likely (M) and
   pessimistic (P) hours, O ≤ M ≤ P.
   - Expected effort = Σ (O + 4M + P) / 6.
   - Contingency = z × √Σ ((P − O) / 6)², with the confidence level chosen per estimate: P50 (z = 0),
     P80 (z = 0.8416) or P90 (z = 1.2816); default P80.
   - Commercial buffer 0; quoted effort = expected + contingency.
   - Decimal arithmetic with recorded rounding; components, inputs, z value and trace are stored as for every
     calculation (invariant 15). Published versions stay reproducible (invariant 16).
3. **Transfer.** Project export, import and refresh admit PERT estimates like the other built-ins.
4. **Service calculator.** The service-specific calculator similar to legacy PSP is scoped separately once the
   owner supplies its details; it may fit the configured format or need its own type under this pattern.

## Consequences

No change to legacy PSP, Direct Hours or configured calculators. Calculation change: dual independent review.
