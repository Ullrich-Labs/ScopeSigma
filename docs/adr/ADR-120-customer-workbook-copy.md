# ADR-120 — Copy hours and remaining effort for the customer workbook

**Status** Accepted by the owner for #1044 (layout confirmed 2026-12-10), D-226.
Amends [ADR-116](ADR-116-weekly-hours-import-and-csv.md) decision 7.

## Context

The project manager fills a time sheet and a remaining-effort forecast in an existing
customer workbook each month. The workbook calculates or holds additional columns beyond
the hours supplied by Progress.

## Decision

- Add **Copy for workbook** to the Hours by week toolbar for everyone who can read Progress.
  The two actions copy tab-separated text and offer selected text in a dialog when automatic
  copying fails. Weekly CSV export remains available.
- Time-sheet rows fill A–L only. Column A is the month of the service date (`Nov-26`),
  D (Leistungsdatum) is the ISO week's Monday in `DD.MM.YYYY` (`23.11.2026`),
  E and F are Modul and billing-package ID, H is Department/Expertise, I is the list of scope
  titles at the chosen level, and L is hours.
  B, C, G, J and K are empty. The workbook continues to supply M–V.
  The owner specified the dotted format for column D after the 2026-12-10 test paste.
- Use the Hours by week figures and contract filter. Order rows by week, billing-package
  list order, then Department/Expertise. Each active package without hours in an imported
  week gets one `n/a`, `n/a`, `0` row. Omit opening balances and weeks without an import.
  A blocked period blocks the time-sheet copy. Preserve signed corrections.
- Remaining effort uses the current Billing packages figures for the chosen contract filter,
  independent of the selected weeks. Copy the package ID and remaining hours in list order.
- Resolve the nearest current billing-package assignment for each work package as in
  [ADR-118](ADR-118-billing-packages-and-remaining-effort.md). When a work package with
  reportable hours or positive remaining effort has no assignment, list it and let the
  user open it in Scope before copying the affected figures.

## Consequences

The fixed layout requires no workbook upload, configuration, or migration. The owner checks
a real paste into a copy of the workbook before confirming Excel compatibility.
