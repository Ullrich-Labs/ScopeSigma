# ADR-104 — Project progress view

**Status:** Accepted by the owner on 2026-11-29 (D-200, spec
#762). Amends D-020 and D-168 / ADR-090 decision 7 for one
view, and the D-096 freeze for this feature only. One additive migration; no existing row is rewritten.
Amended on 2026-12-08 by D-219 / [ADR-116](ADR-116-weekly-hours-import-and-csv.md): the Hours by week view of
Progress has a CSV export.
Amended on 2026-12-09 by D-221 / [ADR-117](ADR-117-automatic-completion-and-verdict-rows.md): where no completion is
entered, Progress calculates one from hours spent ÷ planned hours (decision 2 no longer says "never calculated").
Amended on 2026-12-09 by D-222 / [ADR-118](ADR-118-billing-packages-and-remaining-effort.md): Forecast at finish
= hours spent + remaining effort (decision 5), and Progress gains a Billing packages view.

## Context

A project manager cannot see in the application whether a running project is on track. The Plan view (D-085 /
ADR-042) draws recorded phase dates only. Actual effort is recorded as one running total per work package (D-168 /
ADR-090) but is never set against the estimate, because D-020 forbids estimate-versus-actual comparisons and
ADR-090 decision 7 excludes any variance, ratio or chart. No completion figure exists.

In the UI review of 2026-11-28 the owner asked for a project evaluation screen for project managers that uses actual
effort, shows the plan with today's date, and shows planned against actual effort per phase and against the
timeline, with a completion percentage. The owner's answers of 2026-11-29 to the four open questions of the spec:

1. Completion is entered **per work package**.
2. Actual effort per phase is **the work package's recorded actual, split by its planned phase shares**.
3. "Planned" is **a baseline the project manager picks**.
4. The effort figure is **expected effort**.

## Decision

1. **One comparison view.** The application gains one read-only **Progress** view per project, a workspace tab after
   Plan. It is the only place where planned and actual effort are shown side by side. D-020 otherwise stays:
   expected effort, contingency, commercial buffer, quoted effort and actual effort remain separate metrics, and
   actual effort and completion never feed a calculator, calculation record, estimate total, quoted effort, phase
   allocation, resource demand or a rollup of those values. Scope, Estimates, the details pane, Baselines, Delta,
   the customer Baseline/Delta report and the CSV keep showing no comparison.
2. **Completion per work package.** A work package may carry one optional **completion in percent**, entered by a
   person. Blank means "not recorded", which is different from `0`. It lives in a nullable
   `completion_percent numeric(5,2)` column on `scope_item_revisions` with database checks: `null` or between 0 and
   100, and only a `WORK_PACKAGE` revision may carry a value. It follows ADR-090 decisions 2, 3 and 5 in every
   respect: written through `scope.create` / `scope.revise` under the project write protocol; carried forward by
   every path that writes a scope-item revision; a group rejects a value; shown in the item editor, the details
   pane and item history; an optional hidden-by-default grid column **Completion (%)**; the project export/import
   format moves to the next version with an optional `completionPercent` key under the same absent-key and
   refresh rules as `actualEffortHours`. The Visible rows CSV and the customer report are unchanged.
3. **Planned comes from a chosen baseline.** The view has a baseline selector that defaults to the latest baseline.
   Planned hours, the phase shares of each work package and the phase dates are read from that baseline, so the
   reference does not move with edits. A project without a baseline shows an empty state that names the next step
   (save a baseline). Actual effort and completion are read from the current working state.
4. **Effort figure.** Planned hours are expected effort. Contingency, commercial buffer and quoted effort are not
   shown in this view.
5. **Phase figures.** For each phase, with *p* the planned expected hours a work package allocates to that phase in
   the chosen baseline and *P* the work package's planned total:
   - planned hours = Σ *p*;
   - actual hours = Σ actual × *p* ÷ *P*;
   - work done (hours) = Σ *p* × completion ÷ 100, and work done (%) = work done ÷ planned hours;
   - time used (%) = the share of the phase's dates that lies before today, 0–100.
   A phase, or the project, whose planned hours are zero has no work-done or effort-used percentage: the view
   shows the words "No planned effort" in place of those two percentages and their two bars, and keeps the hour
   figures. Time used depends on the dates alone and is still shown for such a phase when it has both dates. Nothing is divided by zero and no percentage is guessed.
   One completion figure per work package is applied to all of its phases in the same proportion, like its actual
   effort. Arithmetic is decimal and lives in a pure domain module; rounding happens for display only.
6. **Missing and unmatched values are shown, never guessed.**
   - A work package without recorded actual effort or completion counts as zero in the sums; the figure carries the
     existing partial mark with the number of work packages not recorded.
   - A work package that is not in the chosen baseline (added later), or that has no estimate or no phase shares in
     it, has no planned hours. These work packages are listed under "Without planned hours in the chosen baseline",
     each with its actual hours and its reason in words ("Added after the baseline", "No estimate in the baseline",
     "No phase shares in the baseline"), and stay out of the phase figures.
   - A work package retired since the baseline stays in the planned figures; its last recorded actual and
     completion count.
   - A phase without both dates is listed as "Not scheduled" and left out of the time-based figures (as in Plan).
   - **Amendment (#806):** The list also distinguishes "A group in the baseline" and "Retired before the baseline".
     A work package retired before the baseline appears only with recorded actual effort or completion, including
     zero. These rows stay out of the phase figures and totals.
7. **What the view shows.** Extended by [ADR-114](ADR-114-progress-phase-detail.md) with phase detail and a contract breakdown,
   both withdrawn by [ADR-115](ADR-115-progress-gantt-status-date.md), which replaces the labels, the layout and the
   time basis of decisions 5–7 (status date, Gantt, contract filter).
   - Headline figures: work done, effort used, time used and the forecast at finish
     (planned hours × actual ÷ work done, shown only when work done is above zero).
   - The plan: one bar per phase from the baseline dates, filled to its work done, with a Today marker that stays
     visible (pinned to the nearer edge with its date when today is outside the range).
   - Per phase: time used, work done and effort used on one percentage scale, with planned hours, actual hours and a
     status in words.
   - Effort over time: cumulative planned hours (each phase spread evenly over its dates), actual hours and work
     done, the last two taken from the dates of the revisions that recorded them and ending at today.
   Every status has an icon and words; colour never carries meaning alone (invariant 20). A burndown chart is not
   used (see alternatives).
8. **Access.** Everyone who may read the project may open the view; in signed-in mode viewer and up. One additive
   read-only route; it takes no project lock and writes nothing.
9. **Not calculated.** Dependencies, critical path, automatic scheduling and resource utilisation stay future, as in
   D-085.

## Consequences

- One additive migration (next free number at implementation). A rollback to the previous image is safe: older code
  ignores the nullable column, and values entered after the deploy show again once the newer image runs.
- Older installations reject the new export version with the existing "unsupported version" message.
- The split of actual effort and completion over phases is proportional, so a work package that is finished in its
  first phase and not started in its second shows the same percentage in both. The view states this limit.
- The actual and work-done lines are only as current as the entries and step on the days values were entered.
- docs/PRODUCT.md, docs/05 and docs/07 change their "no estimate-versus-actual comparison" wording with the
  implementing tickets, when the behaviour exists.
- Still out of scope: timesheets and dated bookings, per-person or per-phase entry of actual effort, a view across
  projects, exports of this view, any change to calculators or baselines.

## Alternatives considered

- **Completion per phase** (one number the project manager maintains). Less entry work and no migration on scope
  items, but not chosen by the owner: per work package is more precise and sits next to actual effort.
- **Actual hours entered per phase.** Exact, but more entry work and a larger schema change; not chosen.
- **Latest baseline only, or the working estimate as the plan.** A fixed latest baseline gives no choice after a
  re-baseline; the working estimate moves with every edit. Not chosen.
- **Quoted effort.** Includes the commercial buffer, so the project would look healthier than the delivery team's
  figures. Not chosen.
- **Burndown chart.** Reads a scope change between baselines as lost progress. The per-phase bars and the cumulative
  lines keep a scope change visible as a moved plan line.
