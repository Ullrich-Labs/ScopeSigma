# ADR-018 — Real workbook is evidence, not seed data

> Workbook-import operations and implementation requirements: **Superseded by ADR-089 (D-167)**, 2026-11-13. [Retirement decision](ADR-089-retire-legacy-workbook-import.md). Calculator behavior, historical evidence and stored-provenance compatibility remain in force.

**Status:** Accepted — 2026-08-27

## Context

The supplied censored workbook is needed to understand and reproduce legacy
calculations. Copying its real work-package rows into PostgreSQL during schema,
calculator, or automated test work would create an application dataset without the
user deliberately importing it.

## Decision

- Treat the supplied workbook as read-only formula, mapping, and parity evidence.
- Golden tests may reproduce its approved calculations and totals with sanitized,
  minimal fixtures.
- Database seeds and automated tests use synthetic or explicitly sanitized data and
  never copy the real workbook rows.
- Reading, parsing, previewing, and producing a parity report do not commit project
  state.
- Real project data enters PostgreSQL only through the product's explicit import
  preview and guarded commit workflow initiated by the user.
- The commit records source checksum, adapter/mapping versions, user-approved mappings,
  and a `LEGACY_IMPORT` Change Set.

## Consequences

- Calculator and adapter correctness can be proved without populating a live project.
- No hidden seed, startup hook, migration, or test fixture may silently import the
  workbook.
- The M3 database proof uses sanitized fixtures. A real workbook import remains an
  intentional user operation and is not performed merely because the adapter exists.
