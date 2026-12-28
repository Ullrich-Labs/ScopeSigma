# 12 — User Evidence and Input Checklist

The workbook import is retired (D-167); no tool reads `input/legacy/` or `input/phases/` any more. Keep any remaining confidential material there Git-ignored (README files excepted) and never commit it.

## Required before Prompt 01

- [ ] Current Excel PSP workbook
- [ ] Earlier issued version of the same project (optional future validation; not a V0 gate)
- [ ] Unlocked/password information where needed
- [ ] Exact final totals previously issued
- [ ] Known net difference between historical versions (optional future validation)
- [ ] Lookup tables
- [ ] Power Query M code or permission to inspect it
- [ ] Macros/VBA where relevant
- [ ] Screenshots of visible and hidden calculation columns
- [ ] Screenshots of hierarchy, phase, and customer summary views

## Formula evidence

- [ ] Work-package type list
- [ ] T-shirt size list and base-hour table
- [ ] Base documentation/planning formula
- [ ] Integration formula
- [ ] Safety formula
- [ ] Reuse-percentage formula and application order
- [ ] Extra overhead/customer-meeting formula
- [ ] Additional documentation formula
- [ ] Office-testing formula
- [ ] On-machine-testing formula
- [ ] Risk and likelihood formula currently called PERT
- [ ] Commercial basis and buffer formula
- [ ] Quoted-effort formula
- [ ] Intermediate and final rounding rules
- [ ] Blank/zero/error behavior
- [ ] Intentional manual overrides
- [ ] Whether formula or lookup logic changed between issued versions (only if a historical workbook is later supplied)

## Workbook integrity questions

- [ ] Calculation mode: automatic/manual
- [ ] Cached values differ from formula results?
- [ ] External/cross-workbook links?
- [ ] Hidden rows, columns, sheets, or named ranges contributing to totals?
- [ ] Volatile functions such as TODAY/NOW/RAND/OFFSET/INDIRECT?
- [ ] Circular/iterative calculations?
- [ ] Locale-specific numbers/dates/separators?
- [ ] Protected/inaccessible formulas?
- [ ] Macros required to obtain issued totals?

## Hierarchy

- [ ] Meaning of each hierarchy level
- [ ] Maximum/current depth
- [ ] Examples of numbering such as `01.02.03.04`
- [ ] Existing renumbering logic
- [ ] Whether codes are customer-issued references
- [ ] Customer-visible levels
- [ ] Examples of added, removed, moved, renamed, and renumbered items (may be created as ScopeΣ baseline changes)
- [ ] Confirmation that input estimates occur only on leaf work packages
- [ ] Any parent row containing genuine local work in addition to descendant rollup
- [ ] Discipline/status lists

## Tags and dimensions

- [ ] Tag categories and allowed values
- [ ] Feature/option tags used in cost-reduction reviews
- [ ] Machine/system values
- [ ] Whether a work package may belong to several machines/dimensions
- [ ] Examples of shared tagged work packages that are not fully removable

## Resource requirements

- [ ] Controlled resource-type list, for example PLC, SW, Admin, Service
- [ ] Work packages that require several resource types
- [ ] Examples of qualitative resource requirements that must be excluded from FTE totals
- [ ] Examples of independent FTE assignments, such as PLC 20%, Admin 10%, or Service 200%
- [ ] Phase/time bucket over which each FTE percentage applies
- [ ] Authoritative working hours/calendar used to convert FTE demand into resource hours
- [ ] Whether individual named resources are needed later or resource types are sufficient
- [ ] Confirmation that V0 does not require automatic scheduling or resource leveling

## Phases

- [ ] Phase list and hierarchy
- [ ] Start/end dates
- [ ] Working durations and unit
- [ ] Calendars where relevant
- [ ] Microsoft Project TSV/CSV example if available
- [ ] Exact rows considered phases
- [ ] Whether allocations are stored as hours or percentages
- [ ] Single-phase examples
- [ ] Multi-phase software examples
- [ ] Power Query unpivot rules
- [ ] Expected phase totals
- [ ] Source locale/decimal separator/date order/duration notation for each phase file
- [ ] Whether contingency is phase allocated
- [ ] Admin/recurring-effort examples if they are part of the parity project

## Expected-result fixtures

- [ ] Representative rows for every calculator branch
- [ ] Expected component outputs
- [ ] Expected work-package totals
- [ ] Expected phase allocations
- [ ] Expected hierarchy totals at every level
- [ ] Expected final project total
- [ ] Expected A/B contribution drivers for the two ScopeΣ baseline states
- [ ] Known source defects that must be preserved and documented

## UI evidence

- [ ] Daily-use Excel screenshot
- [ ] Calculation/input-column screenshot
- [ ] Fields required on the Scope tab
- [ ] Fields required on the Estimates tab
- [ ] Preferred UI terminology/language
- [ ] Normal laptop resolution/scaling
- [ ] Approximate project size: nodes, work packages, phases, depth

## Operations

- [ ] Development operating systems
- [ ] Git repository/host
- [ ] PostgreSQL provisioning option
- [ ] Whether the app remains local-only during V0
- [ ] Backup destination
- [ ] Confidentiality/sanitization rules
- [ ] Whether a second user/machine will connect before Entra is implemented

## Future evidence, not required for V0

- [ ] Jira/worklog export (exporting groups to Jira is decided as D-198; reading worklogs back stays future)
- [ ] Actual-hours export
- [ ] Change-request templates
- [ ] Offer/change-order templates
- [ ] SharePoint structure
- [ ] PlantUML/Draw.io architecture
- [ ] Additional departmental estimator sheets
- [ ] Historical workbook parity import
