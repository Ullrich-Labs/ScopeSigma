# ADR-024 — Product-led delivery and original-source validation

> Workbook-import operations and implementation requirements: **Superseded by ADR-089 (D-167)**, 2026-11-13. [Retirement decision](ADR-089-retire-legacy-workbook-import.md). Calculator behavior, historical evidence and stored-provenance compatibility remain in force.

**Status:** Accepted by the user — 2026-09-30

## Context

The user approved M3 and clarified that the censored workbook explained the intended
product. Its defects and accidental layout are not requirements for the final
application. The user still wants validation against the original, non-censored
document. That document has not yet been supplied to this checkout.

## Decision

- M3 is accepted, including the corrective implementation and its passing evidence
  for source revision `db81ef9d29817380b601b505a6509fc6cbc3c8f2`. Proceed with M4A.
- The product requirements, consistent calculations, immutable project history, and
  useful review workflows govern development. Exact reproduction of the censored
  workbook is no longer the overall product acceptance gate.
- Retain published legacy calculator versions and their independent regression
  evidence. A future formula improvement is explicit and separately versioned;
  approval does not rewrite stored results or silently change calculator semantics.
- Censored-source placement proposals remain optional import evidence. Do not label
  them as an approved business hierarchy. Their missing relationships do not block
  product development, and no real source is automatically imported.
- Original-source validation is a separate, pending comparison. When the original is
  available, record its fingerprints, selected model/input mappings, expected outputs,
  and classified differences. Preserve confidentiality and distinguish deliberate
  product differences from defects. Do not claim original-source validation from
  censored or synthetic evidence.
- Import rejection, project isolation, decimal precision, coherent reads, immutable
  revisions/baselines, and the existing later milestone gates remain in force.
- M4A browser verification may use explicitly labelled synthetic projects persisted
  through application services. Synthetic examples are not real-source validation.

## Consequences

The user can review the intended application without repairing the context workbook.
M4A delivers the read-only Scope workspace and item drawer; editing, cross-item
Calculation Review, Delta Analysis, and recovery release proof retain their later
milestones. Validation against the original remains pending until it is available.
This decision supersedes ADR-009 and the product-wide gate interpretation of ADR-015;
their historical legacy-profile evidence remains useful.
