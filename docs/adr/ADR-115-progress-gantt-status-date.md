# ADR-115 — Progress Gantt, status date and plain labels

**Status** Accepted by the owner on 2026-12-08 (#1020, D-218;
owner-confirmed prototype on branch `prototype/progress-redesign`). Amends [ADR-104](ADR-104-project-progress-view.md)
decisions 5–7 and withdraws [ADR-114](ADR-114-progress-phase-detail.md). No migration.
Amended on 2026-12-08 by D-219 / [ADR-116](ADR-116-weekly-hours-import-and-csv.md): Progress gains the Hours by week
view and its CSV export (decision 8).
Amended on 2026-12-09 by D-221 / [ADR-117](ADR-117-automatic-completion-and-verdict-rows.md): statuses and missing entries
use the effective completion (entered, else calculated), and Behind / On track appear only on phase and level 1 rows
(decisions 3 and 4).
Amended on 2026-12-09 by D-222 / [ADR-118](ADR-118-billing-packages-and-remaining-effort.md): Forecast at finish
= hours spent + remaining effort (decision 1) and a Billing packages view.

## Context

After testing the #1017 phase detail on 2026-12-08 the owner found the Progress tab hard to read: three
percentages ("Work done", "Effort used", "Time used") that sound alike, a separate detail screen per phase,
and "Behind" judged against today although hours are reported one week late. Fable redesigned the tab as a
prototype, and the owner confirmed it.

## Decision

1. **Labels.** Progress uses **Complete** (planned hours × completion, as a share of planned hours),
   **Hours spent** (recorded actual effort), **Forecast at finish** and **Timeline** (share of the scheduled
   span elapsed, "Day x of y", finish date). The words "Work done", "Effort used" and "Time used" are retired
   from the view, its manual and its specification. The trend lines read **Planned**, **Spent** and
   **Completed**. "No planned effort" becomes **No planned hours**. The formulas of ADR-104 decision 5 are
   unchanged; only their names change.
2. **Status date.** Every project uses the **Friday of the previous ISO week** (Monday–Sunday) as its status
   date, derived from the viewer's local date. The status date counts as a whole day elapsed. "Behind",
   "planned by" and the Timeline tile are evaluated at the end of the status date, because hour reporting runs
   one week behind. Hours spent and completion remain the current recorded values. The status date is visible
   in the toolbar, on the plan and on the trend.
3. **Statuses.** Each row is evaluated in this order: **No planned hours** → **Not scheduled** (the phase lacks
   a date) → **Finished** (complete ≥ 100 %) → **Not started** (the phase starts after the status date and the
   row has no hours spent and no completion above zero; work started early is judged like started work with
   nothing elapsed) → **No completion yet** (no contributing work package has a completion) → **Behind** → **On
   track**. Every status has an icon and words. **Behind** compares the whole percentages as the page shows them,
   rounded half up: a row is behind when its rounded complete % is below its rounded elapsed share at the status
   date, and the project is behind plan when the rounded complete share of its dated work is below the rounded share
   of dated work planned by the status date, both measured against the dated planned hours, so undated hours can
   never dilute late dated work and the page never reads "45 % · planned 45 % · Behind". When phases without dates
   hold planned hours, the tile shows those two dated shares ("dated work: x % done, y % planned by …", "Behind plan
   in dated work"). When the selection has no planned hours in dated phases (for example a contract filter that selects only undated
   work), nothing is judged: the tile keeps the complete % and shows a neutral "No dated planned hours", and a dated
   phase without selected hours reads No planned hours. "No completion yet" was "No entries yet" before the #1022 review. Design owner decisions in the
   #1022 review, 2026-12-08.
4. **Missing entries.** A work package counts as missing only when it should have started: it has planned hours
   in a dated phase that started on or before the status date. The page states the missing counts once. A row
   with some completion and a gap reads "partial". Rows without any completion read "No completion yet".
5. **Plan as a Gantt.** The plan is a collapsible Gantt in the style of MS Project: phase → level 1 → level 2 →
   level 3 of the chosen baseline's hierarchy, never deeper; deeper work packages roll up into their level 3
   ancestor. A row adds up the shares of the selected phase of its own work package or of the packages below
   it, so the rows of one level add up to their parent and to the phase; displayed tenths are reconciled so they
   also add up as shown. Phases show their name only. Columns
   are Planned h, Spent h, Complete and Status. Each bar spans the phase dates and is filled to the row's
   complete share; a status-date line crosses every row. "Expand to" opens all rows to Phases, Level 1, 2 or 3.
6. **Contract filter.** One page-wide filter (All work · Effort based · Fixed price · Not set) restricts the
   tiles, the Gantt and the trend to the work packages of that contract type (the current type, ADR-111; the
   baseline type for a package that has become a group). The option counts are baseline work packages, with or
   without planned hours, and "Not set" shows only while such work packages exist in the baseline. The list of work packages without planned hours is not filtered.
7. **Layout.** A toolbar with Baseline, the contract filter and the status date; four tiles; one card with the
   Plan and Trend views; one collapsed list of work packages without planned hours and the calculation notes
   collapsed at the bottom. The "Each phase" card, the contract breakdown table, the "Not scheduled" list
   (such phases appear as Gantt rows) and the phase detail screen of ADR-114 are removed.
8. Read-only as before: no export, migration or new access. D-020 holds; ADR-104 decisions 1–4, 8 and 9 stand.

## Consequences

- The Progress response changes shape (named fields, rows per phase, one figure set per contract filter). Only
  the Progress tab reads it.
- On a Monday "Behind" still looks at the Friday three days earlier; on a Sunday nine days earlier.
- Weekly hours by discipline, the weekly import week and CSV export follow separately (#1021).

## Alternatives considered

- **Keep the phase detail screen.** Rejected by the owner: one Gantt shows the same rows in context.
- **Status date chosen per project.** Not needed; every project reports on the same weekly rhythm.
- **Evaluate against today.** Reads every project as behind until the weekly hours arrive.
