# ADR-111 — Work-package contract type

**Status** Accepted by the owner on 2026-12-03 (#934, part of #923, D-211)

Fixed-price work is sold at an agreed price. Effort-based work is billed for the
effort spent and normally needs regular progress reporting to the customer.

## Decision

- Store the contract type on each immutable work-package revision. Migration 0034
  adds a nullable enum with no backfill. Groups carry no contract type.
- Require a choice when creating or editing a work package. Historical revisions,
  existing packages, and copies or transfers of those packages can remain unset.
  Current and historical views describe the missing value as “Not set”.
- When creating an estimate, prefill the existing commercial mode with the
  calculator's buffer mode for Fixed price and its no-buffer mode for Effort
  based. The editor lets the user override the default. Changing contract type
  leaves existing estimates and calculated results intact.
- Scope shows the field in the grid, filters and details pane. Staffing shows it
  on individual work-package contributions. Transfer format 1.7, refresh, subtree
  copy and project templates preserve the value. Older transfer files remain
  readable. Baseline comparison and item history detect changes even when total
  hours stay the same.

The budget and offer workflow is tracked in #938.
