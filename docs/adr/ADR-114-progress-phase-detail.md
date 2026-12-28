# ADR-114 — Progress phase detail and contract split

**Status** Withdrawn on 2026-12-08 by D-218 / [ADR-115](ADR-115-progress-gantt-status-date.md) (#1020). Previously accepted by the owner on 2026-12-08 (#1017, D-216)

Project managers need to see which parts of a phase are progressing and how much
effort-based work has been planned, done and spent.

## Decision

This extends [ADR-104](ADR-104-project-progress-view.md) decision 7.

- Open a phase from its row in Progress. The detail shows the phase total and
  contributing scope items at level 2 or 3. The level is kept while Progress
  stays open. Returning to the overview restores the selected baseline and
  timeline resolution.
- Use the chosen baseline's hierarchy, with roots at level 1. A row includes
  its own work package or the work packages below it, using only their shares
  in the selected phase. Work packages above the selected level count in the
  phase total. ADR-104 decisions 5 and 6 apply to each row, including missing
  entries and packages without planned hours. Status uses the phase's dates.
- Show Effort based, Fixed price and Not set side by side in the project
  headline breakdown and for the phase and each item in its detail. Use the
  current work-package contract type from [ADR-111](ADR-111-work-package-contract-type.md).
  If a work package has since become a group, use its baseline contract type.
  A blank value is Not set.
- Planned hours, actual hours and work done hours are additive, including at display precision. Percentages
  use the planned hours of their own contract type. Elapsed time is shared
  across contract types. The headline forecast attributes actual hours and
  the remaining planned work at the project's observed rate to each contract
  type, so the parts reconcile to the project forecast when it is available.
- Reuse the Progress table, native selector and written statuses. The Plan
  bars keep their existing figures. This is a read-only extension to Progress
  over existing data. It adds no export or migration, and D-020 still applies.
