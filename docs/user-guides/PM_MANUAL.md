# ScopeΣ project manager manual

The manual is published as HTML and PDF in the [manual library](../manuals/index.html):

- [Project manager manual (HTML, works offline)](../manuals/pm-manual.html)
- [Project manager manual (PDF, A4)](../manuals/pm-manual.pdf)

The v0.8.2 edition (26 pages) is also the manual the app opens under **Help › User manual**.
Its screenshots come from the synthetic projects DEMO-PLAN and DEMO-MANUAL. This Markdown
page summarises the topics most often looked up; the printable manual has steps for every
feature.

## What is new since the v0.6 manual

- **Projects.** The switcher shows full names and codes. A new project starts with one
  top-level group titled with the project name and the starter Department/Expertise list.
- **Work packages.** **Department/Expertise** (from the project list) and **Contract type**
  (Fixed price or Effort based) are required. Create tags, resource types and departments from
  the work package editor without leaving it.
- **Phases.** Enter **Start date** and **End date** or a **Phase duration (days)** in
  Monday-to-Friday working days. Tick **Ends with milestone** and add a **Milestone label**
  (up to 12 characters). **Remove phase** is available once no current allocation or resource
  assignment uses the phase.
- **Estimates.** Allocate by hours or by **% of expected hours**; **Allocate remaining** fills
  a row with the hours still open. **PERT** offers P50, P80 (default) and P90 with a short
  **Label** per line. **Service** and **Admin duration** are built-in calculators.
- **Staffing.** Calculated for every project from its estimates, in hours or FTE, with cell
  details and **Export to Excel** (Staffing sheet with live formulas, Data and Timeline sheets).
- **Plan and Progress.** **Timeline** switches between weeks, months, quarters and years; the
  Phase column stays visible while scrolling.
- **Baselines.** Open Baselines and switch to Editing to create a baseline.
- **Numbers.** Hours, FTE and weeks drop unneeded trailing zeros.
- **Exports.** Export to MS Project with saved import and merge maps; the Jira logged-effort
  preview says when epics carry their own logged time.

## Sign in

On an installation that uses Microsoft sign-in, choose **Sign in with Microsoft**
and use your organization account. Edits are recorded under your signed-in name.
The **Viewing** and **Editing** modes still protect against accidental changes.
Use **Sign out** in the profile menu when you finish. If a session expires, the
workspace sends you back to sign in.

In unprotected local mode, use **Your name** to set the profile for this browser
before editing. Choose **Save name** to confirm it.

## Share a project

If you are an Owner on an installation that uses Microsoft sign-in, open the
project switcher and choose **Share project…**. Enter the address the person uses
to sign in, choose a role and select **Add**.

- **Viewer** can read and export the project.
- **Editor** can also edit the project and create baselines.
- **Owner** can also hide or unhide the project and manage access.

People who have already signed in get access immediately. A pending invitation
activates when its recipient signs in with the matching email or UPN. The
**People with access** list shows the status. Change a role in the list or choose
**Remove** or **Revoke** and confirm. Add a second signed-in Owner before changing
or removing the only Owner. Expand **Access history** to see recent changes.

## Read the Staffing view

Every project has a **Staffing** tab, calculated from its own work packages. Rows
are the Department/Expertise entries and columns the phases. A cell holds the
expected effort that the department's work packages allocate to that phase.
FTE divides those hours by (phase working days × productive hours per FTE day),
an even spread over the phase; it shows "—" with the reason when a phase has no
dates. Select a cell to list its work packages and hours. Assign resources
separately in Scope.

Switch between **Hours** and **FTE** above the matrix. The **Working days** row
shows the duration of each phase. Hover over a phase name to see its code.
Below the matrix, the **Machine timeline** shows one band per machine with
the phases in the same colours, stacked where they overlap. Name phases
`M1 - Design`, `M2 - Build` and so on to group them by machine. One-day
phases and milestone codes (MRR, MHO, FAT, SAT1 …) appear as diamonds with
their date; a hollow diamond means the milestone has no date yet. Open
**Timeline dates as a table** for every phase with its dates.

Productive hours per FTE day is a project setting (default 7.1). Change it in
**Project setup** while editing. It applies only to Staffing; resource demand
hours in Scope keep their fixed 7.1 h/day.

Choose **Export to Excel** for a workbook: the **Staffing** sheet repeats the matrix with live
formulas (change the productive-hours cell and FTE recalculates), **Data** has one row per
department and phase for pivots, and **Timeline** shades each phase's months. Recalculation in
Excel desktop and Excel on the web is not yet verified.

The [Staffing section](../manuals/pm-manual.html#staffing) explains totals, the
empty-state hints and [the productive-hours setting](../manuals/pm-manual.html#staffing-setting).

## Export to Jira

Open **Export ▾** in Scope or Estimates and choose **Export to Jira…**. Tick
**Export** on the groups to hand over; everything active below them is included. Tick
**Epic** on the groups that become epics; a group ticked Export starts as one, and each
work package goes under the nearest Epic group above it. Work
packages directly under the project, outside any group, cannot be exported yet.
Everyone who may read the project may export it. Choose what to create: epics and
work packages (default), work packages under existing epics (type the key of each
Epic group's existing Jira epic, such as `ABC-123`; nothing is stored), or epics only; and
**Task** or **Story** as the work type of work packages.

The dialog shows the totals (epics, tasks, hours) before anything downloads. It
refuses the export, with a list, while a selected work package has expected effort
not fully allocated to phases, a title (phase suffix included) over 255
characters, or two phases whose names give the same Jira label (such as "Test / QA"
and "Test QA"; rename one). Work packages without an estimate are listed as not
exported.

1. In Rovo, the AI assistant in Jira, switch to **Thinking** mode. Auto mode is
   unreliable for this import.
2. Choose **Copy instructions** (or **Download instructions (.md)**) and paste
   them into a new Rovo chat. Rovo asks which Jira space to use, asks you about
   each likely duplicate and never updates or deletes existing items.

Without Rovo, set **Hand over with** to **Jira importer (CSV files)**: download the
epics file and load it in Jira's CSV importer, type the key of each new epic in the
dialog, then download and load the tasks file. After the first import, check that one
task's original estimate equals that work package's hours in ScopeΣ, listed in the dialog
(Jira counts 8 hours as "1 day").
This route has no duplicate check.

Each ticked group becomes one epic per phase ("Design - Packaging"); each work
package becomes one task per phase, with its expected effort in that phase as the
original estimate. To verify the result, read Rovo's closing import report, then
search Jira for the run label shown in the dialog footer
(`labels = wpexport-…`) and compare the count of items and the sum of original
estimates with the dialog's totals. See the
[manual page](../manuals/pm-manual.html#export-to-jira).

The full guide is [Export to Jira: guide for project managers](JIRA_EXPORT_GUIDE.md): every
notice of the dialog, Rovo's questions and import report, the check in Jira and troubleshooting.

The printable manual’s source is [`docs/manuals/src/pm-manual.html`](../manuals/src/pm-manual.html); rebuild with
[`docs/manuals/build.py`](../manuals/README.md).

## Export to MS Project

Open **Export ▾** in Scope or Estimates and choose **Export to MS Project…**. Keep **Whole
project** or tick groups, check the totals and click **Download for MS Project (.xlsx)**. The
file has one row per group (summary task) and work package (task) with work, actual work,
% complete, phases as text, phase dates where they exist, and the permanent ScopeSigma ID.
Items removed in ScopeΣ stay in the file with the status "Removed in ScopeSigma".

In MS Project, import the first file with the saved map **ScopeSigma first import** and every
later file with **ScopeSigma merge**. The merge map uses the ScopeSigma ID as merge key, so
matched tasks get new values, new items are added at the bottom, and tasks created in MS Project
are never touched. Dates reach MS Project's Start and Finish only on the first import. Set up both
maps with [Export to MS Project: guide for project managers](MS_PROJECT_EXPORT_GUIDE.md), also
printable as the [Export to MS Project manual](../manuals/ms-project-export.html) and on the
[manual page](../manuals/pm-manual.html#export-to-ms-project).

## Read logged effort from Jira

In Jira, export the whole project or use a filter that returns every issue for the work packages
concerned across all phase epics. An epic, sprint or date range can omit time and replace a total
with a subtotal. Include **Issue key**, **Time Spent** and **Labels** in the CSV.

In Scope or Estimates, switch to **Editing** and choose **Import ▾ → Read logged effort from Jira…**.
Choose a Change Set if asked, select the CSV and choose **Preview Jira file**. Compare recorded
hours and file hours, then review the unchanged work packages and problem rows. The preview skips
exported epics with one `grpid-…` label and no `wpid-…` label. Totals use the work package issues’
own **Time Spent** and ignore **Σ Time Spent**. If exported epics carry their own logged time,
the preview says how many epics had that time skipped. Tick any
**Lower than recorded** row only after checking the export is complete. **Save actual effort**
replaces the ticked totals. Item details and Progress show the new values.

### Weekly hours: import on Tuesday, report on Wednesday

When **Weekly hours import (due Tuesday)** is on (Scope, Editing, **Project setup › Weekly hours**),
import the Jira file every Tuesday for the week that ended. The preview asks **This import covers
week N**, pre-filled with last week; choose an earlier week only for a late import. The button reads
**Confirm import for week N** and records the week with the saved totals in one Change Set. You can
confirm with nothing ticked when no totals changed. Importing the same week again replaces it; the
latest import of a week counts. A week before the latest imported week, or one that has not ended,
is refused. While Weekly hours import is on, make only the Tuesday import; a later import of the same week
replaces it and changes that week's figures. Until last week is imported, Progress shows a notice, and **Hours by week** and its export
are blocked for that week; earlier weeks stay available. With the setting off, nothing is blocked
and the import does not ask for a week.

## Read saved states, phase dates and durations

**Saved state** identifies the project as it stood after a saved change. Hover over the number, focus it with the keyboard or tap it for an explanation. In Baselines, **The change adds up exactly** confirms
that the contributions sum to the difference between the two baselines.

Under **Phases**, set a phase’s **Start date**, **End date** or **Phase duration (days)**
(Monday to Friday, no holiday calendar; start and end dates both count). Changing **End date**
updates **Phase duration (days)** live, and typing **Phase duration (days)** updates **End date**
live; only the dates are stored. Resource demand hours per phase are calculated from those dates
as **working days × 7.1 h/day × FTE** (existing phases that already have dates switch to this
date-based figure; undated legacy phases keep their stored duration as a read-only fallback, and
phases with neither show **Set phase dates**). The Project Phases and Plan tables show **Phase duration**
(for example `23 working days`) or `—` when a date is missing. Plan bars and summary tiles
show dates such as **5 Oct 2026**. Plan tables use ISO dates such as `2026-10-05`.
Use **Timeline** to switch between Weeks, Months, Quarters and Years. Choose a coarser
resolution to see more of a long project. The browser remembers your choice for that
project and uses it for both charts in **Progress**.
Workspace timestamps use your browser’s time zone. Hover over one to see its UTC value. The customer report shows UTC.

Open **Technical details** in the relevant pane or card for scope revisions, change
sequences, attribution type and calculator implementation references.

## Check progress against a baseline

Open **Progress** (after Plan) to see whether a running project is on track. It is
read-only and compares a saved baseline with the hours spent and completion recorded
on each work package.

- **Baseline** chooses the plan to compare with; the latest is chosen first. Planned
  hours, phase shares and phase dates come from that baseline.
- **Status date** is the end of last week (Friday). Hours are reported one week late,
  so "Behind" and "planned by" are judged at that date, not today. "Behind" compares the
  whole percentages you see, so 45% against 45% planned is on plan. Work recorded before
  its phase starts reads "On track" or "No completion yet", never "Not started".
  "Behind" and "On track" appear on phases and level 1 rows only; deeper rows show "–".
- **Complete** uses the completion entered on a work package. Where none is entered,
  Progress calculates it as hours spent ÷ planned hours (up to 100 %) and marks it
  **calc.**; nothing calculated is saved. A work package that has used all its hours
  reads 100 % until you enter its real completion, which then wins.
- **Show** limits the whole page to **All work**, **Effort based** or **Fixed price**
  work packages (and **Not set** when some have no contract type). The numbers say how
  many work packages each choice covers.
- The four tiles show **Complete** (with the share planned by the status date; when some
  phases have no dates, "dated work" gives both shares of the dated hours only, and "No dated planned hours" means
  the selection has no hours in dated phases to judge),
  **Hours spent**, **Forecast at finish** and **Timeline** (day x of y and the finish
  date), each with a flag in words such as "Behind plan" or "147 h over for the
  completed work". **Forecast at finish** is hours spent + remaining effort. A current work
  package's remaining effort is its planned hours (the expected effort of its current
  estimate) minus hours spent, or planned hours × (100% − Complete) once completion is
  entered by hand; it is never below 0, and retired work has none.
- When entries are missing, one note says how many work packages lack completion or
  hours. Only work that should already have started counts; a work package with hours
  spent is not missing a completion. Rows with a gap say "partial"; rows with neither
  hours nor completion say "No completion yet".
- **Plan** is a Gantt: one row per phase with Planned h, Spent h, Complete and a status
  in words, and a bar over the phase dates filled to Complete. Select the arrow in front
  of a row (or press Right arrow) to open it down to level 3 of the baseline's
  scope; deeper work packages are counted in their level 3 item. **Expand to** opens all
  rows at once to Phases, Level 1, Level 2 or Level 3. A dashed line marks the status date.
- **Trend** draws the cumulative Planned, Spent and Completed hours; open **Show as
  table** for the numbers.
- **Hours by week** shows the hours booked per week from the weekly imports, by
  **Department/Expertise** and then scope level 2 or 3 (**Scope level**). Choose **From week** and
  **to**, or **Last week** / **Last 4 weeks**. These controls become available after you record the first week.
  If **Weekly hours import** is off, switch to Editing in Scope and turn it on in **Project setup**.
  A week's hours are the difference between its import
  and the import before; the first imported week is the **opening** balance (everything recorded up
  to then; it is included in In period and in the sums). A week with no import shows "–" and its hours
  land in the next imported week. A figure marked **\*** includes a correction: a work package's total was
  lower than at the import before. The sums above
  the table split the period by contract type: **Effort based · to invoice**, **Fixed price · not
  invoiced by hours** and **Contract type not set**. **Export hours (.csv)** saves the same figures,
  one row per Department/Expertise, scope item and contract type, ready for the Wednesday report.
  The view does not need a baseline, but the Progress tab opens only once one exists.
- **Monthly customer workbook:** In **Hours by week**, choose the weeks, contract filter and scope level.
  Open **Copy for workbook › Copy time-sheet rows** and paste into column A of the first empty row
  in **Leistungserfassung**. Fill **Rolle / Tarif** and the status columns in the workbook. The copy
  fills A–L for imported weeks and skips the opening balance. The workbook keeps its M–V formulas
  and entries. Then choose **Copy remaining effort** for the current figures and paste the ID and
  remaining hours into the matching **Monatsreport** rows, checking their order first.
  If a copy is blocked by unassigned work, use **Open in Scope** to find the items and assign a billing
  package on each item or its group in Edit mode. When automatic copying fails, copy the selected
  text in the dialog.
- **Teams without Jira** enter Actual effort by hand in Scope during the week. On Tuesday, open
  Progress and choose **Close week N with the hours entered by hand** (in the note about the missing
  week or in Hours by week; Editing is needed). Confirm the week in the dialog: the week's hours are
  the totals as they stand minus those at the week closed before, exactly as for an import. Closing
  the same week again replaces it. History shows the week as closed by hand.
- **Billing packages** adds up the current work per billing package: ID, Name, Modul,
  Planned h, Spent h and Remaining h, then **Unassigned work** and a **Total** (the rows add up
  to it, in exact hours). Each work package counts under its own billing package, or the nearest
  assigned group above it. Open the list below the table to see which work packages have none.
  **Show** applies; the chosen baseline does not.
- At the bottom, open the list of work packages without planned hours in this baseline:
  added later, shown as groups in the baseline, or missing estimates or hours allocated
  to phases. Work packages retired before the baseline appear only if they have hours or
  completion recorded. **How these figures are calculated** explains the formulas.
- Record **Actual effort (h)** and **Completion (%)** on the work package in Scope (switch to Editing first).
  Enter completion from 0 to 100, or leave it blank to use the calculated value. Hours and completion are split across phases in the same ratio as planned hours.
  If a work package's phase allocations add up to less than its expected hours, only the
  matching share of its hours is counted.

### Billing packages

In Editing, choose a Change Set and open **Project setup › Billing packages**. **Add billing
package** asks for an **ID** (such as AP-001 or CR08, unique in the project), a **Name** and an
optional **Modul**. **Change** renames a package; **Retire** ends it for good: work assigned to it
keeps the assignment and stays readable, but it cannot be chosen again. Then open a group or work
package and choose its **Billing package**. Everything below a group follows it unless a nearer
group or the work package has its own; the empty choice says what is inherited. Scope can show a
**Billing package** column (turn it on under **Columns**), which says "(inherited)" when the
package comes from a group. History lists each change in plain words. Billing packages are not
part of the project file, Refresh from file or Copy to another project.

Exporting or printing the Plan and Trend views and one view across projects are not available. See
the [manual page](../manuals/pm-manual.html#progress).

## See what changed in the project

Open **History** to see every saved Change Set, every baseline and, with
Microsoft sign-in, every sharing change in the project, newest first, with the
person and the time. It is read-only, and Viewers can use it too.

- Narrow the list with **Person**, **From** and **To** (calendar days, both
  included) and **Kind**; **Clear filters** shows everything again.
- Select a Change Set to see its changes in recorded order. Item codes and titles
  are shown "as of this change"; tags and similar entries show the name "as
  recorded".
- Choose **Item history** on a row to open the item in Scope with its **History**
  tab.
- A Change Set that received later edits keeps its place and shows "Last change".
- **Show older changes** loads the next 50 entries, also while colleagues keep
  saving.

Undoing a Change Set, one list across all projects and exporting the history are
not available. See the [manual page](../manuals/pm-manual.html#project-history).
