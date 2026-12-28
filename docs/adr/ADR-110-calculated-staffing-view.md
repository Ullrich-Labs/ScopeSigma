# ADR-110 — Calculated Staffing view for every project

**Status** Accepted by the owner on 2026-12-03 (D-209, #929, tracking #923). Amends
D-189 / [ADR-098](ADR-098-read-only-staffing-evidence-view.md): the calculated view
replaces the mounted evidence. D-189 stays recorded unchanged as history.

**Context** Since v0.6.0 the Staffing tab appears only in a project whose evidence file
the operator has mounted on the server (UNIMA). In the first user training session
(2026-12-03, item 1) project managers asked for Staffing in every project, including
new ones. The owner decided on 2026-12-03: department × phase from work-package hours,
no resource types needed; retire the evidence-file mode once this ships; UNIMA uses the
calculated view. Departments come from the central Department/Expertise list of
D-208 / ADR-109 (#928); phase working days follow D-207 (#927).

## Decision

1. **Every project has a Staffing tab.** It is a read-only view of the project's current
   working state, calculated on the server from project data. A brand-new project shows
   the tab with an empty-state hint until work packages have a Department/Expertise and
   phase allocations. Nothing is mounted, uploaded or stored for the view.
2. **Rows** are the entries of the project's Department/Expertise list, matched by stable
   department ID and shown in list order. A retired entry appears only while work
   packages still reference it. Work packages without a department are counted in a
   row **No Department/Expertise**, so no hours disappear.
3. **Columns** are the project's phases in plan order (parents before children, siblings
   by sort order), followed by **Not allocated to a phase** when any expected effort is
   not allocated to a phase.
4. **Hours** per cell are the sum of the phase allocations of the expected-effort
   allocation targets (metric EXPECTED) of the current estimates of active work packages
   of that department to that phase. Contingency and commercial buffer allocations are
   excluded. **Not allocated to a phase** holds each work package's expected effort minus
   its EXPECTED allocations, when that difference is positive. Retired work packages and
   retired estimates are excluded.
5. **FTE** per cell = hours ÷ (phase working days × productive hours per FTE day).
   Phase working days count Monday to Friday from the start date to the end date, both
   included, with no holiday calendar (D-207). When a phase lacks a start or end date,
   ends before it starts or has no working day, its FTE shows "—" with that reason.
   The **Not allocated to a phase** column has no FTE. Arithmetic is exact decimal
   (Decimal.js); the screen rounds FTE half up to 2 decimal places.
6. **Totals.** Per department: **Total hours** (all its expected effort, unallocated
   included) and **Peak FTE** (the highest phase FTE of the row, with its phase). A phase
   totals row carries the hours and FTE of each phase across departments. The project
   grand total carries the hours. FTE is never summed across phases.
7. **Details.** Selecting a cell lists its work packages with their hours.
8. **Productive hours per FTE day** is a project setting, default **7.1**, greater than 0
   and at most 24 hours, with at most 2 decimal places. It is shown above the table and
   edited in Project Setup in Edit mode. Each change is an immutable revision in its own
   table, written under the project write protocol with a Change Set and an audit event,
   like the template setting (ADR-101). A project without a revision uses the default,
   so the migration (0033) is additive and writes no rows. The setting is not part of
   baselines, project transfer, copy or templates in this version; a new or imported
   project starts at 7.1.
9. **Evidence mode is removed:** the evidence loader and its contract, the
   `STAFFING_EVIDENCE_PATH` setting and release mount, the machine timeline evidence and
   the evidence rehearsal loader. The operations guide notes the removal; an installation
   that set the variable can delete it.

## Consequences

- Staffing figures change whenever estimates, allocations, departments, phase dates or the
  setting change, and need no operator step.
- The UNIMA figures are now calculated from its imported work packages. They may differ
  from the former evidence where the evidence used per-cell productive hours; the owner
  checks them after the deploy.
- Bundle G (#930) exports this matrix to Excel from the same domain module.
- Out of scope: holiday calendars, per-department productive hours, resource types,
  capacity or utilisation, Staffing for baselines.
