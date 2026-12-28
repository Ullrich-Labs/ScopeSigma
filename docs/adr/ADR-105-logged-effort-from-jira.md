# ADR-105 — Logged effort from a Jira file into recorded actual effort

**Status:** Accepted by the owner on 2026-11-29 (D-201, ticket
#746). Amends D-168 / ADR-090 decision 1 and carries out
D-198 / ADR-103 decision 11. Amends the D-096 freeze and the "Jira imports are future" statement in docs/01 for this
feature only. No migration, no connection to Jira.
Amended on 2026-12-08 by D-219 / [ADR-116](ADR-116-weekly-hours-import-and-csv.md): while the Weekly hours import
setting is on, the commit names the week it covers and writes a weekly snapshot (decision 7).

## Context

Actual effort is one running total per work package that a person types into the item editor (D-168 / ADR-090
decision 1). The Progress view (D-200 / ADR-104) is only as good as those entries. Projects exported with the Jira
package (D-198 / ADR-103) carry the label `wpid-<work package id>` on every task, and people log their time in Jira.
ADR-103 decision 11 reserved a later ticket that reads those hours back from a file.

Owner answers on 2026-11-29: **the file is Jira's own issue export; the Jira total replaces the recorded value;
work packages that are not in the file stay unchanged; rows that cannot be matched cleanly are skipped and listed.**

## Decision

1. **What changes in ADR-090 decision 1.** The running total of a work package is entered by a person **or taken
   from a Jira file that a person uploads, previews and confirms**. It is still one total, not a booking, timesheet
   or dated entry, and blank still means "not recorded". Everything else in ADR-090 stays.
2. **The file.** A CSV file from Jira's issue export. It must have an `Issue key` column, a `Time Spent` column and
   at least one `Labels` column (Jira repeats the column once per label); `Summary` is used in messages when present.
   Comma or semicolon as delimiter, UTF-8 with or without a byte-order mark, the size limit of the other uploads.
   A file that is not such a CSV, or lacks a required column, is refused as a whole with the reason. The file is
   read in the request and never stored.
3. **Reading a row.** `Time Spent` is the issue's own logged time in whole seconds, as Jira writes it; the
   aggregated `Σ Time Spent` column is ignored so that sub-task time is never counted twice. A row belongs to the
   work package named by its single `wpid-…` label. As clarified in #826,
   a row with one `grpid-…` label and no `wpid-…` label is recognised as an epic from the export.
   The importer still checks its issue key. A valid epic is omitted from the preview and contributes no time.
4. **Problem rows are skipped and listed, never guessed (invariant 23).** Each is shown in the preview with its
   issue key and one reason in words: no work-package label; more than one work-package label; the label names no
   work package of this project; the work package is retired or is a group; the time is not a whole number of
   seconds zero or above; the issue key is empty. The same issue key twice in one file makes both rows problem
   rows. A work package with at least one problem row that names it (wrong time, duplicate key) gets no total
   from this file and is listed as unchanged with that reason, so a subtotal is never saved in place of a total.
   The clean rows of the other work packages can still be saved.
5. **The total.** The seconds of all clean rows of one work package are added and converted to hours, rounded half
   up to six decimal places (the stored precision). The preview shows up to two decimals and explains that
   comparisons and saves use the full stored precision (#825). A work package whose rows all have an
   empty `Time Spent` is listed as "No time logged in the file" and left unchanged; it is not set to 0.
6. **Replace, and only what the file names.** For each work package with a total, the total replaces the recorded
   actual effort. A work package that is not in the file keeps its value. A total equal to the recorded value
   writes nothing. The file must therefore hold **all** issues of every work package it names: the application
   cannot see issues that were left out of the export. The Jira package can spread the tasks of one work package
   over several epics (one per phase, ADR-103), so one epic is not enough either. The upload dialog and the guide
   say so and tell the user to export the whole Jira project, or a filter that returns every issue of the work
   packages concerned in all phases, never one epic, sprint or date range. As a partial safeguard, a total **lower** than the recorded value is
   marked in the preview with an icon and the words "Lower than recorded", and such rows are unticked by default;
   the user ticks them to accept the lower value.
7. **Preview, then commit.** The preview lists per work package the recorded value, the value from the file and
   the number of issues behind it, then the unchanged work packages of the file and the problem rows. Analysis,
   preview and commit stay separate. The commit is one project mutation under the project write protocol with a
   Change Set chosen as for any other edit: one revision per changed work package, audit event and receipt. The
   preview is bound to the project sequence it was made at; if the project changed since, the commit is refused
   and the user previews again. Nothing is written when there is no change.
8. **Where and who.** The Scope and Estimates toolbars offer **Import ▾ → Read logged effort from Jira…** in Edit
   mode to everyone who may edit the project (signed-in mode: editor and up). It follows the editor rules for
   unsaved work and keyboard use. The Import menu is separate from Export (#824).
9. **Unchanged.** D-020 and ADR-090 decision 7 stay as amended by ADR-104: the values feed the grid column, the
   exports and the Progress view only, never a calculator, estimate total or rollup of estimates. Completion is
   not read from Jira. The diagnosis log receives no file content.

## Consequences

- Uploading the same file twice is harmless. Work packages that the file does not name are never touched. An
  export that holds only some issues of a work package (one sprint, or one epic of a work package whose tasks sit
  in several phase epics) replaces its value with a subtotal. The application cannot detect that in general; it
  marks only a subtotal that is lower than the recorded value (decision 6), so a first upload or a higher subtotal
  passes unmarked. Complete exports are the user's responsibility, and the dialog says so.
- A value typed by hand is overwritten by the next upload that names its work package. The preview shows both
  values before anything is saved, and the item history keeps the old one.
- Time logged on issues without the label (for example issues created by hand in Jira) is not counted; those rows
  are listed so the user can label them in Jira and upload again.
- Rounding to six decimal places can differ from the exact quotient by less than a hundredth of a second per work
  package.
- docs/01, docs/05, docs/07, the Jira export guide and the PM manual change with the implementing ticket.
- Still out of scope: a connection to the Jira API, a Rovo-produced table, dated or per-person bookings, adding to
  an existing value, clearing work packages that are missing from the file, reading completion or status.

## Alternatives considered

- **Rovo-produced table.** Shorter, but its columns depend on a prompt and can vary between runs. Not chosen.
- **Add to the existing value.** Uploading the same file twice would count the hours twice. Not chosen.
- **Treat the file as the whole truth** and set missing work packages to zero. A partial export would wipe values.
  Not chosen.
- **Refuse the whole file on any problem row.** One stray issue would block every upload. Not chosen.
