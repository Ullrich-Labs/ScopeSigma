# ADR-042 — Read-only phase Plan view

Status: Accepted by the owner on 2026-10-30. Decision: D-085. Amended 2026-11-05 by D-137 / [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md) (see the amendment at the end).

## Context

The owner wants to test ScopeDelta on a real customer project and needs to see the
project length at a glance. Phases already carry revisioned start date, finish date,
working duration and parent phase. Requirements links, item dependencies,
dependency-driven scheduling and resource utilization were requested at the same
time; they need schema and scheduling decisions and are not part of this decision.

## Decision

Add a fourth workspace view, **Plan**, on the existing workspace route:

- one read-only query of the project's current phase revisions behind a GET route
  handler (validate, call the application service, serialize);
- a simplified Gantt chart: one bar per dated phase from its recorded start to
  finish, children indented under their parent phase, sorted by the recorded order,
  on a calendar time axis with a today marker;
- a summary of project start (earliest start), project finish (latest finish),
  calendar length in days inclusive, and the number of phases that are not scheduled;
- phases missing a start or finish date are listed as **not scheduled** with what is
  missing; no date, duration or bar is inferred;
- the same values are available as an accessible table; color never carries meaning
  alone.

Date arithmetic lives in a pure domain module. Recorded working duration is shown as
recorded and is not converted into calendar dates.

## Constraints

No migration, new runtime dependency, write path, calculation, scheduling, calendar
interpretation or authorization claim. View/Edit mode does not apply to the Plan view
because it has no editing controls; phases are still edited in the existing phase
editor.

## Consequences

The Plan view shows what was recorded, including overlaps and gaps between phases.
It does not validate phase sequence or compute a critical path. Dependency-driven
scheduling, work-package dates and resource utilization need a separate decision. The time axis always uses weekly ticks, so a
very long or mistyped date range (for example a wrong year) produces a very wide,
horizontally scrolling chart; correct the phase dates in the phase editor.

## Amendment 2026-11-05 — D-137 / ADR-075

Entering Plan while an editor is open follows the ADR-075 §4 rules: a dirty draft goes through the guard (§4.4), a running save or preview blocks the transition with a visible reason (§4.7), and an unknown save outcome offers the §4.8 choices. Navigation never saves. Plan still pauses Edit (ADR-048), has no details pane and does not render the Details toggle. The read-only chart, summary and table are unchanged apart from the shell restyle. See [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md); the text above is kept as the historical record.

## Amendment 2026-12-03 — D-207

Under D-207 (#927, amended 2026-12-03 15:25), the **Working duration** field is replaced in the UI by **Phase duration** in working days (Monday–Friday, no holiday calendar, start and end dates both counted), derived from the recorded start and end dates. The Plan records table shows **Start date**, **End date**, and **Phase duration** (`n working days` or `—` when a date is missing) in place of recorded working duration in hours; the timeline chart, summary tiles and read-only behaviour are unchanged. Current-state and `CAPTURED_PHASE` resource demand hours use `working days × 7.1 h/day × FTE` (`PHASE_DEMAND_HOURS_PER_WORKING_DAY`), so existing dated phases change to the date-based figure; undated legacy phases keep their stored `working_duration_minutes` as a read-only fallback, phases with neither show **Set phase dates**, and frozen `LEGACY_PINNED` baselines and project transfer keep their stored values.
