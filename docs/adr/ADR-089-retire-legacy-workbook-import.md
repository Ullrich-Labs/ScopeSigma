# ADR-089 — Retire the legacy workbook import

**Status:** Accepted by the owner, 2026-11-13 (D-167), ticket #151.

## Context

The workbook importer supports one retired source format. Keeping its adapter, command-line operations and importer-shaped synthetic fixtures creates maintenance work without a current product need. The Legacy PSP calculator is a separate, published calculation model.

## Decision

1. Remove workbook analysis, preview, commit, input instructions and their dedicated tests and commands. There is no workbook import operation in the product or operator tooling.
2. Keep the Legacy PSP calculator, published versions, regression expectations and historical reproducibility unchanged.
3. Preserve the database schema, stored import provenance and all reads needed to open previously imported projects. No migration or historical rewrite accompanies retirement.
4. Keep ADR-050 JSON project transfer/refresh and customer XLSX report export. Their archive/XML support remains where required by these features.
5. Build synthetic datasets from invented domain fixtures through existing application services, with actors, Change Sets and the normal write protocol.
6. Future source imports require a separate specification and ticket. MCP-based import is tracked in #152; it is not implemented here. Future imports retain explicit source profiles, strict validation and preview/commit sequence guards.
7. AGENTS.md invariants 23 and 26 and the import code-boundary bullet are amended to apply to retained project transfer and future imports only.

## Consequences and verification

The workbook-import portions of earlier parity/import decisions are superseded. Historical source evidence and delivery records remain historical; this decision neither validates the original workbook nor alters calculator results. Public snapshot tooling must omit the removed importer contract and rebuild the next snapshot from merged main (#104).

Verify removal searches, unchanged calculator tests, synthetic workspace and performance fixtures, and application read compatibility with SQL-inserted historical provenance. Ticket estimate: 3–5 h to shipped; owner time about 10 min. Independent review, full gate, PR integration and deployment remain the orchestrator's responsibility.
