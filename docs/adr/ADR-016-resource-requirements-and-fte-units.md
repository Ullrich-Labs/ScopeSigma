# ADR-016 — Resource requirements and FTE assignment units

**Status:** Accepted — 2026-08-27

## Context

Work packages may require one or several kinds of resources, such as PLC, software,
administration, or service. Some resources are required only part-time over a longer
period, and the intended analysis is an FTE demand forecast. Therefore, a percentage
cannot be modeled as a share of work-package effort and assignments must not be forced
to total 100%.

Microsoft Project's assignment-unit concept provides the useful core interpretation,
but ScopeDelta V0 does not implement its full scheduling, individual calendars,
availability, or resource-leveling behavior.

## Decision

ScopeDelta models resource demand as controlled, revisioned work-package assignments,
not as free-form tags:

- a project maintains controlled resource types such as `PLC`, `SW`, `ADMIN`, and
  `SERVICE`;
- a work-package revision may carry several resource assignments;
- every quantitative assignment references the exact project phase revision over which
  the demand applies;
- assignment units are stored canonically as an FTE decimal: `0.2` displays as `20%`,
  `1` as `100%`, and `2` as `200%`;
- assignments are independent and their sum has no validation meaning;
- the same resource type may have different FTE units in different phases;
- a null FTE quantity means the resource is qualitatively required but is excluded
  from numeric FTE totals;
- FTE demand for a resource type and phase is the sum of assignment units;
- when phase working hours are authoritative, resource-demand hours equal
  `assignment units × phase working hours`;
- resource-demand hours remain separate from expected effort and commercial buffer.

Example:

```text
M1 - SW Programming: PLC 20%, Admin 10%  -> 0.3 total FTE
M1 - FAT:            Service 200%         -> 2.0 Service FTE
```

Neither line is required to total 100%.

## Consequences

- Users can filter work packages by resource type and aggregate FTE demand by phase.
- Part-time assignments over long phases and multi-person demand can both be expressed.
- Several qualitative resources can be recorded before numeric staffing is known.
- A phase assignment forms an explicit resource-by-phase matrix; no cross-product is
  inferred from effort allocations.
- Work-package effort and staffing demand can be compared but are not silently forced
  to reconcile.
- Calendar-dated FTE charts and derived resource hours require approved phase dates and
  working durations. Without them, the application can still report FTE by named phase.
- Changing a resource assignment is a material Change Set mutation and is preserved in
  baselines and delta analysis.
- The exact schema is implemented in M2B after the normalized phase schema exists.
