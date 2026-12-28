# 05 — V0 Estimation Engine

## Implemented corrective release

New managed calculations use `260722-v2` (ADR-023). Original `260722-v1` implementations
and published records remain available for historical inspection. Existing v1 input
precision limitations are not repaired by rewriting immutable history; upgrading an
estimate is an explicit model change in a new Change Set.

Model-specific Zod schemas reject unsupported numeric scale above six decimals and
out-of-range storage outputs. Canonical accepted inputs replay all v2 stored outputs.
Business `ROUNDUP(...,0)` behavior is unchanged. The named likely-rounding component
records the raw business adjustment and the six-decimal serialization residual, so
stored components exactly reconcile to the authoritative stored total. Direct Hours
records its six-decimal HALF_UP storage rounding explicitly.

Published input schemas, component/rounding manifests, implementation references, and
lookup entries must exactly match the managed versioned artifact. The v2 input schema
also accepts the one fixed, family-specific Zod 4.6.6 representation under ADR-061
decision 5; fresh publications still store the original artifact. Unknown published
families are not executable. PlanningService derives outputs on the server and rejects
supplied totals, components, warnings, or trace that differ from that execution. UI
handlers must use input-only calculation commands rather than expose persistence DTOs.

## New Legacy input guard (D-119, 2026-11-02)

[ADR-061](adr/ADR-061-legacy-blank-type-unknown-size-guard.md) rejects new Legacy
calculations with a blank work package type and nonblank size text that is neither
a recognised size nor a non-negative number. The error is on `inputsJson.sizeOrDirectHours`
with code `BLANK_TYPE_UNKNOWN_SIZE`. Blank type with blank, known or numeric size
remains valid (ADR-021). The guard runs at write and import boundaries, after
committed-request receipt handling. Preview mirrors it on the size field.

Published v1/v2 calculations and historical replay stay unchanged. Existing affected
records show a derived notice in the editor, details pane and the Estimates tab;
reads, baseline creation, export, retirement and unchanged refresh carry-over are
allowed. Saving any estimate change requires correcting or clearing the unknown size.
No migration or stored warning/trace rewrite is involved.

## Post-V0 configured component build-up (#110)

[D-166 / ADR-088](adr/ADR-088-installation-wide-configured-calculators.md) adds one fixed maintained engine,
`component-build-up-v1`, alongside the unchanged Legacy PSP and Direct Hours publications. Authors configure
data using normal fields; there is no formula/code editor, arbitrary executable schema or rules engine.

Each enabled component is reference person-hours per declared unit × quantity × selected applicable
multipliers. Disabled components contribute zero. The configured engine uses its own 80-digit Decimal context
so the bounded four-factor/six-place raw product is exact; the legacy context is unchanged. Storage rounds components HALF_UP to six places,
then sums the stored components into expected effort. One explicit 0–100% contingency is applied once to
that total and rounded once. Store it separately; commercial buffer is zero for this method and quoted
hours equal expected + contingency + commercial buffer. Component/contingency traces retain raw arithmetic,
selected applicability and rounding residuals. No legacy commercial or calculation behavior changes.

The bounded format permits 1–20 components, 0–4 factor groups with 1–5 choices each, multipliers 0.1–3,
reference hours/quantities 0–10,000, up to six decimals and explicitly integer-only count units. Defaults,
keys, ranges, applicability, storage limits and at least two independently expected worked examples must
validate before publication. Unknown/missing keys and ambiguous numbers fail, rather than being coerced.
The application checks both the complete published configuration and its generated manifests before
admitting execution. Historical replay uses the exact stored definition and maintained engine, not the
latest family publication. A new version never changes an old result or baseline.

The PLC starter includes sequence, alarm, machine-parameter, OPC UA, HMI, offline/regression testing of both
choices and commissioning components. Its reference hours and factors are provisional engineering assumptions,
without historical calibration or benchmark claims. It has no safety assessment. Standard quantities give
28 expected + 2.8 contingency = 30.8 quoted hours; extended/restricted gives 33.5 + 6.7 = 40.2; commissioning
disabled gives 24 + 2.4 = 26.4. See the ADR for all component values and publication examples.

## Objective

The V0 estimation engine must reproduce the supplied Excel calculations exactly and expose how each result was obtained.

It must not improve, normalize, rename, reinterpret, or replace the legacy logic until parity has been accepted.

## Calculator contract

Each named calculator is a pure TypeScript module implementing a contract equivalent to:

```ts
interface EstimationCalculator<I, O> {
  familyKey: string;
  version: string;
  inputSchema: ZodSchema<I>;
  calculate(input: I, context: CalculatorContext): CalculationResult<O>;
}
```

A `CalculationResult` contains:

```text
validated inputs
model version
lookup version IDs
ordered components
expected effort total
contingency total
commercial buffer total
quoted effort total
rounding trace
structured warnings
human-readable calculation trace
```

No calculator reads the database directly. The application layer loads published model/lookup data and passes immutable values into the calculator.

## V0 calculator profiles

### Legacy PSP Estimator

The exact profile name and version are finalized after Prompt 01. Expected inputs based on current context include:

- work-package type;
- T-shirt size;
- integration requirement;
- safety relevance;
- reuse percentage;
- extra overhead/customer coordination;
- additional documentation;
- office testing;
- on-machine testing;
- risk inputs currently described as risk and likelihood;
- commercial basis and buffer where applicable;
- phase information/allocation rules where applicable.

These are context expectations, not formula specifications. Prompt 01 must map every input, lookup, formula, component, and rounding point from the workbook.

If a historical workbook is explicitly added later and uses different formulas or
lookup tables, implement separate published model and/or lookup versions.

### Direct Hours

Minimum simple profile:

```text
Input:
- expected effort hours
- optional contingency hours
- optional commercial buffer input only if the approved legacy mapping requires it
- optional quoted effort override with reason

Output components:
- direct_hours/direct_effort
- direct_hours/contingency, when non-zero
- direct_hours/commercial_buffer, when non-zero
```

The exact commercial formula is not assumed. Where no approved rule exists, quoted effort equals expected plus explicitly entered contingency and no commercial buffer.

### Deferred additional source profiles

ADR-015 defers calculator profiles from every source sheet outside the accepted parity
table. Those sheets may be retained as future evidence, but their formulas are not
implemented for V0 current-source parity. Adding one later requires a separately
approved mapping, version, and golden fixtures.

Possible evidence-driven inputs include:

- phase working duration;
- resource count;
- hours per resource/week;
- team hours/week;
- allocation percentage;
- meeting count, attendees, and duration.

Do not implement these variants merely because they are plausible or present elsewhere
in the workbook.

## Component model

Every calculator emits ordered components with stable fully qualified keys.

Example categories:

```text
EXPECTED
CONTINGENCY
COMMERCIAL_BUFFER
```

Example component keys are illustrative until Prompt 01 freezes them:

```text
legacy_psp/base_engineering
legacy_psp/base_documentation
legacy_psp/integration_addition
legacy_psp/safety_addition
legacy_psp/reuse_adjustment
legacy_psp/additional_documentation
legacy_psp/office_testing
legacy_psp/machine_testing
legacy_psp/risk_contingency
legacy_psp/commercial_buffer
```

Component keys are calculator-family vocabulary. Renaming a key after published baselines would destroy delta continuity; changes require a new model version and explicit migration/compatibility decision.

## Totals

The calculator returns separate stored totals:

```text
expected_effort_hours
contingency_hours
commercial_buffer_hours
quoted_effort_hours
```

No general formula is imposed for `quoted_effort_hours`. It is calculated exactly as the approved source model specifies.

Actual effort is not a calculator output. Since D-168 /
[ADR-090](adr/ADR-090-recorded-actual-effort-per-work-package.md) a work package may record one
running total of actual effort (`scope_item_revisions.actual_effort_hours`). Enter it in the item editor or
preview and save totals from a Jira issue CSV ([ADR-105](adr/ADR-105-logged-effort-from-jira.md)).
The file's own logged seconds are summed per work package and converted to hours, rounded half up to
six decimal places. Each selected file total replaces its recorded value in one Change Set.
It is a separate metric (D-020): no calculator, calculation record, estimate total, quoted effort,
phase allocation or rollup of those values reads it. The read-only Progress view
compares actual and completion with the chosen baseline’s expected effort and phase
shares ([ADR-104](adr/ADR-104-project-progress-view.md)).

phase allocation or rollup of those values reads it, and the application offers no
estimate-versus-actual comparison outside the read-only Progress view (D-200 /
[ADR-104](adr/ADR-104-project-progress-view.md)), which sets planned expected effort from a chosen baseline against
actual effort and completion for display only.

## Decimal and rounding rules

Prompt 01 must document for each metric:

- input parsing scale;
- lookup precision;
- intermediate arithmetic order;
- whether and where Excel rounds intermediate values;
- final storage/display scale;
- rounding mode;
- blank versus zero behavior;
- percentage interpretation;
- behavior of error values.

Rules:

1. Use arbitrary-precision decimal arithmetic.
2. Never use binary floating point for authoritative hours.
3. Apply rounding only at source-defined points.
4. Reject values with unsupported precision instead of silently coercing them.
5. Store authoritative results at the approved scale.
6. Display formatting may add trailing zeros but cannot change the stored value.
7. Golden tests include every rounding boundary found in the workbook.

## Manual overrides

If the source contains intentional hard-coded overrides in otherwise calculated columns, model them explicitly:

- component `source_kind = MANUAL_OVERRIDE`;
- `is_overridden = true`;
- required `override_reason`;
- visible trace showing source and replaced calculated value where available.

Do not allow direct editing of calculated outputs without this explicit override mechanism.

## Phase allocations

The model manifest states for each component whether phase allocation is:

- `NONE`;
- `OPTIONAL`;
- `REQUIRED`.

Allocation basis is evidence-driven:

- `HOURS`: entered/source hours are authoritative;
- `PERCENT`: percentages are source basis and resolve to hours.

Store basis and resolved hours. Required allocations must resolve exactly to the component value after the approved rounding/residual rule.

Contingency is allocated only if the source workbook allocates it. Commercial buffer is not phase allocated in V0.

A phase revision change never modifies an existing estimate revision. The user creates a new estimate revision if recalculation or reallocation is intended.

## Calculation trace

A calculation trace must be readable without opening Excel. It should identify:

- each input and source;
- each lookup key and returned value;
- intermediate formulas in business terms;
- rounding actions;
- component outputs;
- total reconciliation;
- phase-allocation resolution;
- overrides and warnings.

The trace is structured JSON for machine inspection plus a rendered readable view.

## Determinism

For identical:

- calculator implementation;
- model version;
- lookup versions;
- inputs;
- phase basis;

the calculator must return identical stored decimal outputs and ordered components.

This is demonstrated by fixtures and repeat execution. V0 does not require an elaborate production hash framework.

## Future estimation methods

The architecture should allow future calculators, but V0 must not implement:

- control estimates;
- allocation envelopes;
- analogous/reference-class estimates;
- Monte Carlo;
- AI estimates;
- automatic historical calibration;
- generic formula expressions.
