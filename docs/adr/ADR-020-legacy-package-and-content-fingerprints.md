# ADR-020 — Legacy package and authoritative-content fingerprints

> Workbook-import operations and implementation requirements: **Superseded by ADR-089 (D-167)**, 2026-11-13. [Retirement decision](ADR-089-retire-legacy-workbook-import.md). Calculator behavior, historical evidence and stored-provenance compatibility remain in force.

**Status:** Accepted — 2026-08-28

## Context

The current censored `260722_XXX-PSP.xlsm` and the temporary snapshot inspected during M1
have different package SHA-256 digests. Both digests stay in the private record and are
omitted from this public copy.

Read-only inspection of the current package found the accepted source rows, the
approved named formulas and lookup values, all documented formula exceptions, exact
cache-normalized phase reconciliation, and the approved totals retained in private evidence. An OOXML package can change when Excel rewrites
metadata, caches, or unrelated parts even when the authoritative source content has
not changed.

## Decision

Every preview and committed import records two independent fingerprints:

1. the SHA-256 of the complete source package bytes;
2. a deterministic SHA-256 over the parsed, canonical approved source content used by
   the adapter, including authoritative work-package cells, formulas, defined names,
   and lookup/configuration cells.

The current package's authoritative-content fingerprint (kept in the private record) is
recorded under the
implemented `psp-xlsm/260722-v1` canonicalization. A preview is bound to both fingerprints and its
source format profile; changing any of them requires a new preview. Reports retain the
M1 package checksum as prior evidence and classify the package mismatch explicitly.

## Consequences

- ScopeDelta never claims byte identity when the package changed.
- A formula, input, lookup, or accepted allocation change necessarily changes the
  authoritative-content fingerprint and invalidates the preview.
- Unrelated workbook packaging changes remain visible provenance instead of becoming
  an unexplained calculation mismatch.
- The real workbook remains read-only evidence and is not imported automatically.
