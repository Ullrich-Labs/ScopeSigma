# ADR-098 — Read-only Staffing evidence view

Status: Accepted on 2026-11-23 (D-189, #578). Amended on 2026-12-03 by D-209 /
[ADR-110](ADR-110-calculated-staffing-view.md): the Staffing view is calculated from
project data in every project and the mounted evidence mode is removed.

## Decision

Ship the reviewed Staffing view in v0.6.0. It shows the phase-by-department
effort matrix, required FTE, and a machine timeline with linked cell details.
The instance operator can supply the overview and timeline as read-only mounted
evidence. Without evidence for the selected project, Staffing shows an empty state.

Use the project's current work-package hours for the displayed calculated results.
Required FTE is a phase average: hours divided by working days and effective
productive hours per day. Retain source precision and explain missing time or
rate inputs. Do not aggregate FTE across departments or phases. Show unavailable
dates distinctly from dates supplied by the evidence.

This adds a read-only view and route. It does not change the estimate model,
assignment protocol, stored project data, or database schema. The rehearsal loader
stays in `scripts/dev/` and uses the existing project-transfer protocol. Customer
figures, screenshots, and evidence are kept outside source and release artifacts.
