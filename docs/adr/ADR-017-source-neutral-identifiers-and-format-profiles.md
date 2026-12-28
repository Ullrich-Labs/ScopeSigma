# ADR-017 — Source-neutral identifiers and format profiles

> Workbook-import operations and implementation requirements: **Superseded by ADR-089 (D-167)**, 2026-11-13. [Retirement decision](ADR-089-retire-legacy-workbook-import.md). Calculator behavior, historical evidence and stored-provenance compatibility remain in force.

**Status:** Accepted

## Context

The legacy workbook labels one source sheet with a department name and its retained
Power Query declares culture `en-CH`. Those are properties of one evidence source, not
ownership rules for project phases or universal formatting assumptions. Future phase
files may use different decimal separators, date orders, duration notation, and
regional settings.

## Decision

- Department, workbook, sheet, table, query, and source-culture labels are retained in
  import provenance and audit traces only.
- Application-facing adapter, calculator, lookup, hierarchy, and phase identifiers do
  not contain a department name.
- A phase is owned by its project through UUIDv7 identity. Its optional external ID is
  derived from the project phase source and never prefixed with the importing
  department.
- Every import records an explicit format profile, including source locale where
  relevant, decimal/group separators, date interpretation, duration unit, and Excel
  date system when applicable.
- Native OOXML numeric values are read as locale-neutral numbers. Localized text values
  are parsed only through the selected profile.
- Ambiguous text such as `01/02/2026` is rejected unless the profile makes its meaning
  unambiguous. Preview shows original text, parsed value, and selected profile.
- Internal numbers, dates, durations, and percentages use canonical typed values;
  display localization is separate.

## Consequences

- The application does not imply that a department owns a project phase.
- The same importer can safely process phase sources from different regions without a
  global locale switch.
- Import reports remain auditable because original text and the exact parsing profile
  are preserved.
- A format-profile change creates a new adapter/import-profile version and requires a
  fresh preview; it never silently changes committed values.
