# ADR-090 — Recorded actual effort per work package

**Status:** Accepted by the owner on 2026-11-13 (D-168, ticket
#155). Amends the D-096 pilot-first freeze and the
"actual effort is not recorded in the V0 workspace" statements in docs/PRODUCT.md and docs/05 for this feature only.
D-020 stays in force. One additive migration; no existing row is rewritten.
Amended on 2026-11-29 by D-200 / [ADR-104](ADR-104-project-progress-view.md): decision 7 no longer applies to
the read-only Progress view, which shows planned and actual effort side by side; it stays in force everywhere else.
Amended on 2026-11-29 by D-201 / [ADR-105](ADR-105-logged-effort-from-jira.md): the total of decision 1 may also be
taken from a Jira file that a person uploads, previews and confirms.

## Context

D-020 keeps expected effort, contingency, commercial buffer, quoted effort and actual effort as separate metrics so
that the application never shows a misleading estimate-versus-actual comparison. Until now V0 recorded no actual
effort at all (docs/PRODUCT.md, docs/05 "Totals", docs/01 and docs/09 list actual-hours feedback as future).

On 2026-11-13 the owner asked, from a review, to record actual effort for retrospective analysis and to improve
future estimates outside the application. Owner answers: **per work package; one running total; an optional grid
column plus exports**; built as overnight work.

The workspace grid has no in-cell editing and no column chooser today. Every field of a scope item is edited in the
item editor (`scope.revise`) with the write protocol, conflict panel and keyboard behaviour that come with it; the
toolbar's **Column widths** dialog (#124) offers pointer-free width controls.

## Decision

1. **What is recorded.** A work package may carry one optional **actual effort in hours**: a running total entered by
   a person, not a booking, timesheet or dated entry. Blank means "not recorded", which is different from `0`.
2. **Where it lives.** A nullable `actual_effort_hours numeric(18,6)` column on `scope_item_revisions`, so it is
   revisioned like the other work-package fields (invariants 5 and 6). Database checks: the value is `null` or
   `>= 0`, and only a `WORK_PACKAGE` revision may carry a non-null value. The migration only adds the column and the
   checks; existing revisions keep `null`. Baselines capture it through the revision IDs they already reference
   (invariant 8); there is no extra baseline logic.
3. **How it is written.** Through the existing `scope.create` / `scope.revise` commands as field
   `actualEffortHours` (decimal string or `null`), so the project write protocol applies unchanged: one change set,
   one revision per entity and sequence, base-revision check with HTTP 409, audit event and receipt; repeated staged
   edits are flattened. Validation (Zod + Decimal.js): blank (`null`) or a non-negative plain decimal with at most
   12 integer digits and 6 decimal places, the limits of estimate hours; no localized numbers, signs, exponents or
   silent rounding. A group rejects a non-null value (422). Changing a work package with a value into a group is
   rejected until the value is cleared in the same change, so nothing is dropped silently. Every path that writes a
   new scope-item revision (move, reorder, retirement, refresh import; a later compensating revert under ADR-066,
   still Proposed, must restore it like any other field) carries the previous value forward unless the command
   changes it; project import creates new items with the file value or none (the legacy workbook importer is retired by
   D-167 / ADR-089).
4. **How it is shown.**
   - An optional grid column **Actual effort (h)** in the Scope activity, hidden by default and switched on in the
     toolbar's column dialog (decision 6). It is read-only in the grid in both modes, like every other grid cell;
     Edit mode changes it in the item editor.
   - A group shows the sum of the actual effort of the active work packages below it that match the current
     filters, exactly like Expected (h). When at least one of those work packages has no value, the cell shows the
     existing **partial** mark (icon plus the words "Partial total" for assistive technology) and the tooltip and full
     value add "Partial: actual effort not recorded for N work packages". When none has a value the group shows the
     empty dash read as "Not recorded". Retired work packages are excluded (the workspace holds active items only).
   - The details pane lists **Actual effort** in the item-details list next to Discipline and Status, not in the
     estimate totals block, so the two metrics are not presented as a comparison.
   - Item history shows actual-effort changes like any other field change (the project-wide change log of
     ADR-066 is not implemented yet and will include it).
   - Delta and baseline-comparison views, the customer Baseline/Delta report and the calculators do not use it.
5. **Exports.**
   - Project export/import (ADR-050) moves to format version **1.2**: work packages may carry an optional
     `actualEffortHours` (decimal string or `null`). Export always writes the key for work packages (`null` when
     blank). Import still reads 1.0 and 1.1 files, which have no such key. An absent key means "not stated": a new
     project gets no value and a refresh import keeps the existing value; a present key (including `null`) is a field
     value and a refresh lists a difference as a field change in its preview like other scope fields.
   - The Estimates **Visible rows** CSV gains one trailing column `Actual effort (work packages only) · h` with the
     exact stored value for work packages and an empty cell for blanks and groups. Spreadsheet users sum it
     themselves; the CSV never states a rollup that could hide missing values.
   - The customer Baseline/Delta XLSX report is unchanged: it lists baseline-to-baseline changes of estimated
     effort, and actual effort is not part of a baseline delta (decision 4).
6. **Column chooser.** The toolbar dialog that sizes columns becomes **Columns** (trigger name "Columns", dialog
   "Columns · Scope" / "Columns · Estimates") and gains a **Shown** column: a checkbox for each optional column (today
   only Actual effort (h)) and the text "Always shown" for the others. The choice is a per-browser layout preference
   stored like column widths (local storage, wrapped in try/catch), never project data. A hidden column cannot be
   resized or fitted (those buttons are `aria-disabled` with the reason "Column hidden").
7. **D-020 stays.** Actual effort never feeds a calculator, calculation record, estimate total, quoted effort, phase
   allocation, resource demand or rollup of those values. The application shows no estimate-versus-actual variance,
   ratio, chart or colour. Calculator regression expectations stay unchanged.

## Consequences

- Retrospective analysis is possible from the export files and the CSV without a timesheet feature.
- One additive migration (next free number at implementation); a rollback to the previous image is safe because the
  older code ignores the extra nullable column, but values entered after the deploy are only visible again once the
  newer image runs.
- Older installations reject a 1.2 export with the existing "unsupported version" message instead of an unknown-key
  error.
- Still out of scope: dated bookings or timesheets, per-phase or per-resource actuals, variance views or charts,
  feeding actuals into calculators, MCP import (#152).

## Alternatives considered

- **In-cell grid editing.** Rejected for this ticket: the grid has no editable cells, and adding an editing model to
  the virtualized grid (focus, conflict, change-set and keyboard behaviour) is a separate design. The item editor
  already provides all of that.
- **Actual effort on the estimate revision.** Rejected: it would tie actual effort to the calculator record that
  D-020 keeps separate, and an unestimated work package could not carry a value.
- **Dated entries summed to a total.** Rejected by the owner's answer (one running total).
