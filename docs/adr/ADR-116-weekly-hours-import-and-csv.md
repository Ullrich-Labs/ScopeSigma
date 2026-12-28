# ADR-116 — Weekly hours: import week, blocking and CSV export

**Status** Accepted by the owner on 2026-12-08 (#1021, D-219;
owner-confirmed prototype on branch `prototype/progress-redesign`, "Hours by week" view and "Last week's hours
import" states; design owner Fable). Amends [ADR-105](ADR-105-logged-effort-from-jira.md) decision 7 (week
confirmation, snapshot-only import), [ADR-104](ADR-104-project-progress-view.md) consequences ("exports of this view"
out of scope) and [ADR-115](ADR-115-progress-gantt-status-date.md) decision 8 ("no export"). [ADR-090](ADR-090-recorded-actual-effort-per-work-package.md)
stays: actual effort is still one running total per work package. One additive migration (0036).
Amended on 2026-12-09 by D-223 (#1042): a week can also be
closed with the hours entered by hand, without a Jira file (decisions 2 and 6, amendment notes).

## Context

The project manager sends a weekly report on Wednesday that covers the previous week (Monday–Friday). It is the basis
for invoicing effort-based hours and for internal and external progress reports. The hours come from a Jira export
that is imported on Tuesday (ADR-105). The application stores only running totals, so it cannot say which hours belong
to which week, and nothing tells the project manager that last week's import is missing.

## Decision

1. **Project setting.** A project gains the revisioned setting **Weekly hours import** (off by default), changed in
   Project setup like the Staffing setting (ADR-110 decision 8): one immutable row per change in
   `project_weekly_hours_setting_revisions`, the latest sequence is current, written under the project write protocol
   with a Change Set, audit event `PROJECT_WEEKLY_HOURS_SETTING_CHANGED` and receipt. The import is due on **Tuesday**
   for the week before; the day is fixed text, not a setting.
2. **Week confirmation (amends ADR-105 decision 7).** While the setting is on, the Jira logged-effort import asks
   "This import covers week N", pre-filled with **last week** (the ISO week, Monday–Sunday, before the one that
   contains today in the user's time zone, read from the server clock). The week may not be **earlier than the latest
   imported week** nor **later than last week**. The commit then also writes one **weekly hours snapshot** in the same
   transaction, project sequence and Change Set as the totals it saves. While the setting is off, nothing changes and
   no snapshot is written; a request that disagrees with the current setting is refused and the user previews again.
   With the setting on, an import whose totals are all unchanged can still be confirmed: it writes only the snapshot
   (a week without new hours), so "Nothing is written when there is no change" no longer holds for that case.
   **Amendment (D-223, #1042):** while the setting is on, an editor can also **close week N with the hours entered by
   hand**, without a Jira file. It writes the same snapshot from the recorded totals as they stand, in its own Change Set
   and project sequence under the project write protocol, with audit event `WEEKLY_HOURS_WEEK_CLOSED` (summary source
   `MANUAL`) instead of `WEEKLY_HOURS_IMPORT_CONFIRMED`; the snapshot row itself is identical. The same week limits apply,
   and closing a week that already has a snapshot warns "This replaces the earlier import of week N" before confirming.
3. **The snapshot stores no hours.** `weekly_hours_snapshots` holds project, week (its Monday), project sequence,
   Change Set, person and time. Composite foreign keys keep the Change Set in the same project; one snapshot per
   project sequence. A database trigger rejects every update and delete (invariant 11; only the whole-project purge of
   ADR-049 removes them). The week's hours are read from the existing immutable scope-item revisions.
4. **A week's hours.** For each work package, a week's hours = its recorded actual effort as of the sequence of that
   week's snapshot minus its recorded actual effort as of the previous imported week's snapshot (blank counts as 0).
   - The first imported week carries the **opening balance**: everything recorded up to that import. It is labelled
     "Opening balance", never presented as hours worked in that week.
   - Hours typed by hand between two imports count in the next imported week.
   - A lower total gives negative hours and is shown as a **correction** with an asterisk and words.
   - A second import for the same week **replaces** the first: the latest snapshot of a week counts. Earlier snapshots
     stay stored but are not used.
   - A week without a snapshot shows "no import"; its hours appear in the next imported week. Booking dates are not read.
   - The opening balance plus all imported weeks equals the recorded total at the latest import. Hours recorded since
     then are shown as not yet imported.
   The arithmetic is decimal in a pure domain module; the date is passed in.
5. **Hours by week view.** A third view in the Progress card, next to Plan and Trend: from-week and to-week, presets
   "Last week" and "Last 4 weeks", and scope level 2 or 3. Rows: a total, then **Department/Expertise** (the work
   package's current entry, ADR-109; invariant 25: never an import department label; "No Department/Expertise" when
   empty), then the scope item at the chosen level (deeper work packages roll up into their level-2 or level-3
   ancestor; a work package above that level is its own row). Never deeper than Department/Expertise plus one scope
   level. Totals for Effort based, Fixed price and Not set are shown above the grid; the page-wide contract filter of
   ADR-115 decision 6 filters the grid, using each work package's current contract type. Retired work packages keep
   their hours. Hours only: no rates or amounts. The view is independent of the chosen baseline.
6. **Blocking.** While the setting is on and last week has no snapshot, a notice says so, with the due Tuesday, and
   the view and its export are **blocked** for any range that includes last week. The notice offers "Import hours for
   week N", which opens the Jira import in Scope (Edit mode), and "Show earlier weeks". Earlier weeks stay available;
   weeks that were never imported show "no import".
   **Amendment (D-223, #1042):** the notice and the blocked panel also offer **Close week N with the hours entered by
   hand** to editors, next to "Import hours for week N"; with the setting off it is not offered.
7. **Export hours (.csv).** For the chosen weeks, level and contract filter: one row per Department/Expertise, scope
   item and contract type, one column per week (`2026-W49`), and a total column; UTF-8 with byte-order mark,
   comma-separated, CRLF, text cells protected against spreadsheet formulas. Week and total cells are plain
   numbers with two decimals (a correction stays a negative number, without "*"; a week without import is empty), so
   spreadsheets add them. It is built from the same figures as the
   screen, so its rows add up to the screen. It is disabled while the range is blocked. An owner Excel template is a
   later feature. **Amendment (D-226, #1044):** [ADR-120](ADR-120-customer-workbook-copy.md) adds two
   plain-text copy actions for the owner's workbook layout.
8. **Access.** Everyone who may read the project sees the view and may export; the setting and the import follow the
   editor rules (signed-in mode: editor and up). D-020 holds: weekly hours never feed a calculator, estimate, baseline
   or rollup of estimates.

## Consequences

- One additive migration: two new tables, triggers and the purge function's table list. A rollback to the previous
  image is safe; older code ignores the tables, and snapshots written after the deploy count again once the newer
  image runs.
- Weekly figures are only as complete as the Jira exports (ADR-105 consequences). A partial export shows up as a
  correction in a later week once the full export is imported.
- The setting and snapshots are not part of the project transfer format or copy between projects.
- A project without a baseline has no Progress page, so it has no Hours by week view either.
- The PM manual, docs/07 and DESIGN notes describe the Tuesday import and Wednesday report.

## Alternatives considered

- **Store each week's hours.** Duplicates what the revisions already hold and can drift from them. Not chosen.
- **Read Jira booking dates.** Needs per-booking data that ADR-105 does not import. Not chosen (owner decision).
- **Allow any earlier week label.** Would rewrite the past weeks of an already sent report. Not chosen.
- **Keep the first snapshot of a week.** A corrected re-import on Tuesday afternoon would be ignored. Not chosen.
