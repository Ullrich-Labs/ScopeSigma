# 08 — Retired Workbook Import and Calculator Evidence

## Current boundary

Workbook import was retired on 2026-11-13 by [ADR-089 (D-167)](adr/ADR-089-retire-legacy-workbook-import.md). Legacy PSP calculations and stored provenance remain supported; future MCP-based imports are tracked separately in #152.

There is no workbook analysis, preview, check or commit command. Existing imported projects remain readable, including their source references, import rows, mappings, immutable calculations and baselines. No schema migration or historical data rewrite accompanies retirement.

## Supported project transfer

[ADR-050](adr/ADR-050-project-export-and-import.md) JSON project export/import and
[ADR-056](adr/ADR-056-refresh-import-into-existing-project.md) refresh remain supported.
Refresh preserves stable references, presents conflicts and warnings, and commits under a Change Set and the observed project sequence. Keep the exported `source` block unchanged and export again after each refresh. Customer XLSX report export also remains supported.

## Published calculation evidence

Legacy PSP and Direct Hours published versions, lookups and arithmetic remain unchanged.
`src/domain/calculators/synthetic-regression.test.ts` characterizes published behavior
with invented inputs; boundary and help-example tests retain their expected values.
This does not establish independent original-source validation. ADR-024's original,
non-censored reference comparison remains pending and separate from product delivery.
Historical workbook evidence and acceptance records remain historical.

## Synthetic verification

`src/domain/fixtures/synthetic-project.ts` defines invented calculator inputs, phase
allocations and hierarchy. `src/application/synthetic-project.ts` seeds empty synthetic
projects through the normal atomic refresh application service, including actor,
Change Set, immutable revisions and mutation receipt. It creates no workbook provenance.
The small dataset has 3 groups, 12 estimates (10 Legacy PSP, 2 Direct Hours), 20 phases,
two populated branches, one empty group and one project root. Expected effort remains
321.500000 hours and quoted effort 340.531250 hours. The large mixed fixture has 30
groups and 3,000 work packages plus one root. Separate SQL fixtures prove stored
historical import provenance still opens through application reads.

## Future source imports

Any future import needs its own approved ticket. Preserve explicit source format
profiles; reject ambiguous localized numbers, dates, percentages and durations,
duplicates, invalid identifiers, unsupported formulas and uncertain matches. Analysis,
preview and commit remain separate, with stable identities and sequence guards.
Ticket #152 does not authorize implementation in #151.
