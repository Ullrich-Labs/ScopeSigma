# ScopeΣ project transfer: specification for AI assistants

Current transfer definitions for tags, dimension values and resource types may include
`"retired": true`. Omit the property for active definitions; `false` is invalid. The flag
is forbidden on item references and on legacy 1.0 intake files. New-project import
reproduces retired definitions and their existing assignments. Older strict parsers
reject files containing the flag. Exports carry current labels,
without rename history. Retire or rename choices in Project setup.

Format `scopesigma.project-transfer`, version `1.8`. Current built-in calculator versions are
`260722-v2` for Direct Hours and Legacy PSP, `261124-v1` for PERT, and `261202-v1` for Service
and Admin duration.

> **For the person using this file.** Paste everything below the line into any AI chat
> (or attach this file), then describe your project. The assistant asks questions and then
> returns one JSON file. Save it as `<project-code>.scopesigma.json`.
> `scopesigma-project-transfer.schema.json` checks its structure, and
> `example-project-transfer.json` is a complete worked example. Use Import project for a new project,
> or Refresh from file for an edited export of an existing project. [README.md](README.md)
> describes its status and how the file maps to ScopeΣ.

---

## 1. Your task

You help me prepare a project for **ScopeΣ**, an engineering scope and estimation
tool. We discuss the project together. When I ask for the file, you return **one JSON
document** in the format below. A new draft creates a new project; an edited export updates
its existing project through refresh. The proposal is checked against section 6 and reviewed
before it is loaded.

Work in this order:

1. Read my description and ask the questions you need: the deliverables, the phases and
   their dates, the resource types, and the estimating basis. Ask in short batches.
2. Propose the structure (groups, work packages and phases) in a readable list and let me
   correct it.
3. Produce the JSON only when I ask for it, or when I confirm the structure.
4. Put every assumption you made and every open question in `reviewNotes`. Never present a
   guessed number as a fact. If you have no basis for an estimate, omit `estimate` for that
   work package and list it in `reviewNotes.openQuestions`.

### Updating an existing project

When I give you a project export to update, start from the **latest export** and edit it with
code or a structured tool. Return the complete project, including every unchanged item.

- Never edit or replace **`source`**: preserve its kind, sequence, export time, project code
  and application metadata exactly. ScopeΣ protects local changes only if this base is
  truthful; it can check plausibility but cannot prove it.
- Keep **`project.code` and every existing ref unchanged**. Match by stable refs, never by
  title, outline code, phase code, hierarchy path or spreadsheet row. The existing root stays.
- New scope items and phases need refs such as `new-gripper`. Never invent export-form refs
  or use a single letter, a hyphen and hex digits (for example `s-feed-bed`); damaged or
  unknown identity-like refs are rejected, never treated as additions.
- Never omit an item unless I deliberately remove it. Omission retires it and its removed
  subtree; retirement is terminal. Never delete phases or change a node's `type`.
- If a workbook row might be an existing item, **do not decide**. List the uncertain rows and
  ask me to confirm “same item” (keep the ref) or “new item”. Only then produce the file.
  Record confirmed new items in `reviewNotes`. A similar title is only a warning aid.
- When changing estimate inputs, **drop `calculated` and `calculatorVersion` and provide
  `PERCENT` allocation rows totalling 100**. You cannot run ScopeΣ's calculator to
  produce matching HOURS. The application calculates and converts against the new effort.
  Leaving an estimate's inputs and allocations unchanged with no `calculatorVersion` keeps
  its stored version, including historical v1 estimates; it does not silently upgrade it.
- Keep vocabulary keys. Refresh adds new entries but retains existing project labels and
  name; do not propose vocabulary renames by adding a replacement key.

The person opens **Refresh from file** in Edit mode, reviews the changes and kept local edits,
chooses every conflict, updates the preview and acknowledges each warning before committing one
Change Set. The file's `changeSet`, if present, prefills that reason. **Export again after every
refresh before the next round of edits**. The same file cannot be applied twice; another file
from an older base can duplicate earlier additions. Legacy workbook refresh is deferred; the
workflow above is a manually reviewed transfer preparation, not deterministic workbook matching.

## 2. Concepts

| Concept | Meaning |
|---|---|
| Project | One container with a unique `code` and a `name`. |
| Change set | The reason for the initial load: a reason code and a short internal explanation. |
| Project root | Exactly one top-level group, normally titled like the project. Everything else sits below it. |
| Group (`GROUP`) | A pure rollup folder. It may contain groups and work packages. It never has its own estimate, resources or hours. |
| Work package (`WORK_PACKAGE`) | A leaf unit of work. It has no children and at most one estimate. |
| Phase | A project time bucket such as Design, Programming or FAT. Phases can nest. Estimates and resource demand reference phases. |
| Estimate | The expected effort of one work package, produced by a named calculation model from its inputs. ScopeΣ calculates the hours; you supply inputs, not results. |
| Phase allocation | How a work package's expected effort is split across phases. It must account for all of the expected effort. |
| Resource assignment | A required resource type on a work package. A percentage is an independent FTE requirement during one phase (20 = 0.2 FTE, 200 = two people). It is not a share of the estimate hours, it may exceed 100, and assignments never need to add up to 100. |
| Tag | A controlled marker as `category` + `name`. Use category `FEATURE` for customer-visible features or options. Tags never replace discipline, phase or status. |
| Dimension | A controlled classification with a fixed list of values, for example `machine` = Cell 1 / Infeed. The `machine` dimension appears as its own grid column. |

Expected effort, contingency, commercial buffer and quoted effort are separate quantities.
Quoted effort = expected effort + contingency + commercial buffer. Contingency is always 0
in the current calculators. Only expected effort is allocated to phases.

## 3. Output rules

- Return exactly one fenced code block tagged `json`, with no comments, no trailing commas
  and nothing after the block except an optional short summary.
- **Decimal quantities are strings** (the export source changeSequence is an integer): `"40"`, `"0.15"`, `"12.5"`. Use a dot as the decimal
  separator. Never use thousands separators, units, `%` signs, `h` suffixes, scientific
  notation or negative values. At most 6 decimal places (2 for resource percentages).
- Dates are real calendar dates as `YYYY-MM-DD`, or `null`.
- `ref` values are lowercase slugs (`a-z`, `0-9`, `-`, starting with a letter or digit,
  at most 80 characters). New draft refs link items inside this file and are never stored as stable identity.
  Export refs carry existing stable identity for refresh and must be preserved unchanged.
- Array order is display order. Do not add sort-order fields.
- Omit optional fields you have no value for. Do not use empty strings; use `null` or omit
  the field.
- Use only the fields defined here. Unknown fields make the file invalid.
- Prefer clear, single-line labels for new drafts. The contract also preserves stored multi-line text; it does not impose a character whitelist.

## 4. Document structure

```json
{
  "format": "scopesigma.project-transfer",
  "formatVersion": "1.4",
  "source":        { "kind": "DRAFT" },
  "project":       { "code": "ACME-CELL-2027", "name": "ACME palletising cell" },
  "changeSet":     { "reasonCode": "NEW_CUSTOMER_REQUIREMENT", "internalReason": "…", "customerExplanation": null },
  "reviewNotes":   { "assumptions": [], "openQuestions": [], "sources": [] },
  "departments": [ { "name": "Automation" } ],
  "resourceTypes": [ { "key": "PLC", "name": "PLC programmer" } ],
  "tags":          [ { "category": "FEATURE", "name": "Safety" } ],
  "dimensions":    [ { "key": "machine", "name": "Machine", "isMultiValue": false,
                       "values": [ { "key": "CELL1", "label": "Cell 1" } ] } ],
  "phases":        [ { "ref": "design", "name": "Design", "children": [] } ],
  "scope":         { "ref": "project-root", "type": "GROUP", "title": "ACME palletising cell", "children": [] }
}
```

The contract requires `format`, `formatVersion` and `project`. AI drafts should also include
`source: { "kind": "DRAFT" }`, `changeSet` and one root `GROUP` in `scope`. Exports omit
`changeSet` and `reviewNotes`; the importing user will supply the reason. `scope` may be
omitted for a project without active scope. Other lists are optional; omit empty lists
except required `dimensions[].values` and `phaseAllocation.rows`, which may be empty.
Exports describe current working state, without history, baselines or the hidden flag.
Their `source` records application, known revision, export time, project code and sequence.

## 5. Field reference

### 5.1 `project`

| Field | Required | Rule |
|---|---|---|
| `code` | yes | Unique nonblank code, at most 100 characters. Prefer capital letters, digits, `.`, `_`, `-` in new drafts, for example `ACME-CELL-2027`. |
| `name` | yes | Display name, at most 300 characters. |

### 5.2 `changeSet`

| Field | Required | Rule |
|---|---|---|
| `reasonCode` | yes | Usually `NEW_CUSTOMER_REQUIREMENT`. Allowed: `NEW_CUSTOMER_REQUIREMENT`, `CLARIFIED_SCOPE`, `MISSING_SCOPE_ADDED`, `SCOPE_REMOVED`, `ARCHITECTURE_CHANGE`, `ADDITIONAL_INTERFACE`, `SAFETY_REQUIREMENT`, `REUSE_ASSUMPTION_CHANGED`, `TESTING_STRATEGY_CHANGED`, `DOCUMENTATION_REQUIREMENT`, `ESTIMATION_CORRECTION`, `MODEL_OR_LOOKUP_CHANGE`, `PHASE_ALLOCATION_CHANGED`, `STRUCTURAL_REORGANISATION`, `OTHER`. |
| `internalReason` | yes | One or two sentences on where this scope came from, at most 2,000 characters. |
| `customerExplanation` | no | Customer-facing wording, or `null`. |

### 5.3 `reviewNotes` (not loaded)

`assumptions`, `openQuestions` and `sources` are lists of strings for the human reviewer.
They are not stored in the project.

### 5.4 `resourceTypes`, `tags`, `dimensions`

| List | Fields | Rule |
|---|---|---|
| `resourceTypes` | `key`, `name` | `key` is a short code such as `PLC`, `ROBOT` or `PM`. Declare each resource type used by a work package. |
| `tags` | `category`, `name` | Declare each tag used by a scope item. Use category `FEATURE` for features and options. |
| `dimensions` | `key`, `name`, `isMultiValue`, `values[]` with `key` and `label` | `isMultiValue: false` means a scope item may carry at most one value of that dimension. |

For new drafts, recommend keys and tag categories of at most 100 characters and names
and labels of at most 200. These lengths are authoring guidance for tags, dimensions,
dimension values and item dimension references: the contract places no length caps on
those fields, so legacy text survives export. Resource-type keys and names retain schema
limits of 100 and 200. Vocabulary text remains nonblank without leading/trailing spaces. Prefer distinct keys, names and labels (V5). Exact database duplicates block import;
additional collisions after normalisation raise W1 for acknowledgement. A dimension
may have no values. Legacy labels may contain line breaks.

### 5.5 `phases` (a tree)

| Field | Required | Rule |
|---|---|---|
| `ref` | yes | Unique among phases. |
| `name` | yes | At most 300 characters. |
| `phaseCode` | no | A short display code such as `P11`. |
| `endsWithMilestone` | no | Boolean, default false. A milestone uses the phase finish date. |
| `milestoneLabel` | no | Trimmed text of at most 12 characters, or null. If absent, show the phase’s short name. |
| `externalSource`, `externalId` | no | Supply both or neither; preserved external provenance. |
| `startDate`, `finishDate` | no | `YYYY-MM-DD`. The finish date may not precede the start date. |
| `workingDurationMinutes` | no | Working time of the phase in minutes, as a decimal string (20 working days × 8 h = `"9600"`). ScopeΣ needs it to turn FTE percentages into demand hours. Calendar dates alone do not supply it. |
| `calendarName`, `notes` | no | Free text. |
| `children` | no | Sub-phases, same shape. |

Prefer **leaf phases** (phases without children) for new drafts. Parent phases are valid
and raise W2 for acknowledgement.

### 5.6 `scope` (the project root and its tree)

Fields for both types:

| Field | Required | Rule |
|---|---|---|
| `ref` | yes | Unique among all scope items. |
| `type` | yes | `GROUP` or `WORK_PACKAGE`. The root must be `GROUP`. |
| `title` | yes | For new drafts, recommend at most 500 characters; the contract has no length cap. Describe the deliverable, for example "HMI alarm overview screen". |
| `outlineCode` | no | A display code such as `1.2.3`. The contract accepts any non-empty string and preserves leading/trailing spaces; prefer trimmed codes for drafts. Prefer unique codes; duplicates raise W4. Placement comes from the tree, not from this code. |
| `description` | no | Content, boundaries and exclusions of the item. |
| `discipline` | no | Engineering discipline, for example `Automation`, `Robotics`, `Electrical`, `Project management`. Use consistent spelling. |
| `statusCode` | no | Short status, for example `TO_CONFIRM`. |
| `tags` | no | List of `{ "category", "name" }`. Each must be declared in `tags`. |
| `dimensionValues` | no | List of `{ "dimension": <dimension key>, "value": <value key> }`. |

`GROUP` only: optional `children` (a list of scope items). A group may not
have `estimate` or `resources`.

`WORK_PACKAGE` only (no `children`):

| Field | Required | Rule |
|---|---|---|
| `completionPercent` | no | Format 1.4 only. A plain decimal string from 0 to 100 with up to two decimal places, or `null` to clear it. Omit to keep the stored value on refresh or leave it blank on new-project import. |
| `resources` | no | List of `{ "resourceType": <key>, "phase": <phase ref or null>, "percent": <string or null> }`. A `percent` must be above 0 and requires a `phase`. Omit `percent` for a qualitative requirement ("needs a PLC programmer"). |
| `estimate` | no | See section 7. Omit it when there is no basis yet. A work package without an estimate can be loaded, but the project cannot be baselined until every work package is estimated. |

## 6. Validation rules

Import errors block the whole file. Warnings require acknowledgement in preview; they
are never silently corrected. These V-rules map to the authoritative
[ADR-050 rule table](../../adr/ADR-050-project-export-and-import.md).

| Spec rule | Meaning | ADR-050 ids |
|---|---|---|
| V1 | Contract structure; 1.0 drafts are relabelled with a compatibility warning. | E1, W6 |
| V2 | Project code is unused under project creation's controlled-name comparison. | E2 |
| V3 | Refs are unique separately among phases and scope items. | E3 |
| V4 | Resource-type keys, tag category/name pairs, dimension/value keys and phase refs resolve exactly. | E4 |
| V5 | Database vocabulary uniqueness holds; other normalised collisions need acknowledgement. | E5, W1 |
| V6 | Single-value dimensions have at most one selection; tags, values and resource type/phase pairs do not repeat. | E6 |
| V7 | Optional scope is one GROUP root; groups own no estimates/resources; work packages are leaves. | E7 |
| V8 | Prefer leaf phases; parent-phase allocations and resources raise a warning. | W2 |
| V9 | Phases do not repeat in allocations. PERCENT totals 100; HOURS totals recalculated expected effort for every built-in model. Empty rows require zero effort. A zero-weight HOURS allocation cannot fund positive recalculated effort. | E8 |
| V10 | Commercial buffer and phase external-source/id pairs must be complete and consistent. | E9 |
| V11 | Current calculator accepts inputs, including legacy type/size and override hours/reason, and returns numeric expected effort; recalculation differences require acknowledgement. | E10, W3 |
| V12 | Dates are real and finish is not before start. | E11 |
| V13 | Prefer unique outline codes; duplicates need acknowledgement. | W4 |
| V14 | Resource percent is positive and requires a phase. | E12 |
| V15 | File stays within the shared limits: 10 MiB UTF-8, 5,000 scope items including root, 1,000 phases, depth 64 (root = 1); at most 1,000,000 JSON values, 50,000 entries in any array (including every `tags` array) and JSON depth 160 (D-124). | E13 |
| V16 | Work packages without estimates raise a warning and prevent baselining. | W5 |

JSON Schema checks structure, literals, bounds and patterns, but **cannot express the
Zod refinements** for commercial-mode/buffer pairing, phase externalSource/externalId
pairing, ordered PERT line hours, or resource percent requiring a phase. Import must check them with the contract.
JSON Schema also cannot enforce project-code availability, reference uniqueness and exact
resolution, database uniqueness semantics, single-value cardinality, duplicate selections,
parent-phase warnings, allocation sums, calculator validity or reproducibility, calendar
and date ordering, outline-code collisions, missing-estimate warnings or the import size
policy. Those checks belong to import analysis under the ids above.

E5 uses database semantics: resource and dimension keys and value keys within a dimension
are exact; tags use category plus stored normalised name. W1 additionally compares NFKC,
trimmed, collapsed-whitespace, case-normalised keys, names and labels. It is guidance,
not permission to rewrite stored text.

## 7. Estimates

Each estimate has `model`, `inputs`, `phaseAllocation` and optional `calculatorVersion`,
`calculated` totals and `rationale`. Exports always name the stored calculator version and
include stored expectedEffortHours, contingencyHours, commercialBufferHours and
quotedEffortHours in `calculated`. AI drafts may omit results; they must not invent them.
Import will run the current calculator and compare versions and supplied totals. W3
requires explicit acceptance of differences and any allocation redistribution. Historical
source calculations remain untouched. Refresh resolves only estimates it writes; an omitted
version with unchanged inputs and allocations preserves the stored estimate/version.

Input values are copied verbatim by export, including v1 precision beyond six decimals;
current import calculator validation may reject these under E10. Stored numeric totals,
allocation hours and durations use minimal decimal strings. Resource percents have at
most seven integer and two decimal digits.

### 7.1 `direct_hours` (default: use this unless told otherwise)

You state the expected engineering hours directly.

| Input | Required | Rule |
|---|---|---|
| `directEffortHours` | yes | Expected effort in hours, for example `"56"`. |
| `commercialMode` | yes | `EFFORT_DRIVEN` (no buffer) or `FIXED` (adds a buffer). |
| `commercialBufferRate` | for `FIXED` | A decimal rate, not a percentage: `"0.15"` means 15%. `null` or omitted with `EFFORT_DRIVEN`. |

Expected effort = `directEffortHours`. Buffer = expected effort × rate (in `FIXED` only).
Quoted effort = expected effort + buffer.

`phaseAllocation` may use `HOURS` (rows add up exactly to `directEffortHours`) or
`PERCENT` (rows add up to `100`).

### 7.2 `legacy_psp` (only when I give you the type and size)

This is the calibrated legacy calculator. ScopeΣ derives the hours from a lookup table,
so you cannot know the exact result in advance. Use it only when I provide the work-package
type and size or explicitly ask for it.

| Input | Required | Rule |
|---|---|---|
| `workPackageType` | yes | For new drafts, choose a known calculator type: `Programming logic (per module/sequence)`, `Robot task`, `Robot configuration`, `OPC UA interface (per endpoint/model)`, `HMI view/flow`, `Safety/interlocks package`, `System integration glue`, `PLC SW/HW Configuration`, `Structure`, `Based on Master`. |
| `sizeOrDirectHours` | yes | `XS`, `S`, `M`, `L`, `XL`, or base hours as a decimal string. |
| `novelty` | no | Weight ≥ 0; adds base × weight × 0.3. |
| `integration` | no | Weight ≥ 0; adds base × weight × 0.2. |
| `safety` | no | Weight ≥ 0; adds base × weight × 0.2. |
| `reusePercent` | no | `0`–`100`; reduces base hours plus the weight additions. |
| `overheadHours`, `documentationHours`, `officeTestingHours`, `machineTestingHours` | no | Extra hours ≥ 0, added after reuse. |
| `riskLikelihood`, `riskImpact` | no | Decimals ≥ 0 (typically 1–5) or `null`. They widen the optimistic/pessimistic range and affect PERT, not likely effort. |
| `commercialMode` | yes | `EFFORT_DRIVEN` selects the likely effort (rounded up to whole hours). `FIXED` selects the PERT value and applies the buffer. |
| `commercialBufferRate` | for `FIXED` | A decimal rate such as `"0.2"`. `null` or omitted with `EFFORT_DRIVEN`. |

Base hours by type and size (XS / S / M / L / XL): Programming logic 6/12/24/48/80; Robot
task 4/8/16/32/64; Robot configuration 2/4/8/16/32; OPC UA interface 4/8/16/32/48; HMI
view/flow 3/6/12/24/36; Safety/interlocks 6/12/24/48/72; System integration glue
4/8/16/32/48; PLC SW/HW Configuration 4/8/16/32/48; Structure and Based on Master 0.
Planning hours are added only for a size letter: 1/2/4/8/12. A numeric
`sizeOrDirectHours` adds no planning hours.

`Structure` and `Based on Master` contribute only planning and extra hours. `FIXED` mode
needs a likely effort above zero; otherwise there is no PERT value and the estimate is
rejected. Use `direct_hours` for such items.

For AI drafts, use `PERCENT` for `legacy_psp`, because the selected effort is calculated.
The contract also accepts `HOURS` for every built-in model; exports always use `HOURS`.
Legacy `workPackageType`, `sizeOrDirectHours`, override `hours` and override `reason`
are plain strings in the contract with no length caps or numeric patterns. Their validity
is checked by running the current calculator (E10), not by JSON Schema. The type and size
may be blank. Preserve stored v1 values verbatim, including spaces and long text; a
transfer schema match alone does not guarantee those inputs can be imported. Approved
overrides are `selectedEffortOverride: { hours, reason, sourceFormula }`, with nullable
sourceFormula. Exports supply null when older stored overrides have no sourceFormula.
Direct inputs may carry `sourceKind` (`DIRECT` or `DIRECT_FORMULA`) and optional
`sourceFormula`; preserve these when editing an exported document.

### 7.3 `pert` (three-point estimate)

Use this model when optimistic, most likely and pessimistic effort are known for each
line. Put 1–20 entries in `inputs.lines`. Each line has a trimmed `label` of 1–200
characters and `optimisticHours`, `mostLikelyHours` and `pessimisticHours` as decimal
strings from 0 to 100,000 with at most six decimal places. Optimistic ≤ most likely ≤
pessimistic. The optional `inputs.confidenceLevel` is `P50`, `P80` (default) or `P90`.

Expected effort is Σ (O + 4M + P) / 6. Contingency is z × √Σ ((P − O) / 6)² using
z = 0, 0.8416 or 1.2816 respectively. Both round half up to six decimal places.
The commercial buffer is zero. Quoted effort adds the two rounded amounts. Phase
allocation covers expected effort. PERT requires format 1.3 or later.

### 7.3a `service` and `admin_duration` (ADR-108)

Both need format 1.5 or later. Decimal inputs are strings with at most six decimal places.
`commercialMode` is `EFFORT_DRIVEN` or `FIXED`; `FIXED` needs `commercialBufferRate` from 0
to 10 (a fraction: `"0.2"` is 20%). The buffer is expected effort × rate, and quoted effort
adds the two amounts, each rounded half up to six decimal places. There is no contingency.

`service`: `baseHours` (0–100,000), `complexity` (`HIGH`, `MEDIUM` or `LOW`), `experienced`
(boolean), `fteCount` (above 0, at most 100) and `machineTimeNeeded` (boolean). Expected effort
is base hours × factor × FTE count. The factor is 1.4 / 1.2 for `HIGH`, 1.2 / 1.0 for `MEDIUM`
and 1.1 / 0.8 for `LOW` (not experienced / experienced). Machine time is information only.

`admin_duration`: `hoursPerWeek` (0–168), `durationWorkingDays` (0–10,000), `fteCount` (above 0,
at most 100) and `shareRatio` (0–1). Expected effort is hours per week ÷ 5 × working days ×
FTE count × share.

### 7.4 Phase allocation

```json
"phaseAllocation": {
  "mode": "PERCENT",
  "rows": [ { "phase": "programming", "value": "70" }, { "phase": "fat", "value": "30" } ]
}
```

ScopeΣ stores phase allocations as hours. `PERCENT` is a drafting aid: at load time
each share is converted once into hours of the calculated expected effort and the
percentages are not kept. The importer being built will convert them as follows: each row gets expected effort × share / 100, rounded
down to 6 decimal places; the remaining 0.000001-hour units go one each to the rows with
the largest discarded remainder (ties go to the earlier row). No row becomes negative, and
the rows add up exactly to the expected effort. When W3 is accepted for HOURS rows
whose total differs from the new effort, the importer uses their old hours as weights
with the same largest-remainder rule and previews the old and new per-phase hours.

## 8. Complete example

See `example-project-transfer.json`. Condensed, with simplified values:

```json
{
  "format": "scopesigma.project-transfer",
  "formatVersion": "1.8",
  "project": { "code": "EXAMPLE-CELL-2027", "name": "Example palletising cell" },
  "changeSet": { "reasonCode": "NEW_CUSTOMER_REQUIREMENT", "internalReason": "Initial scope from the requirement discussion of 2026-10-30." },
  "reviewNotes": { "assumptions": ["Customer supplies conveyor controls."], "openQuestions": ["Second HMI panel at infeed?"] },
  "resourceTypes": [ { "key": "PLC", "name": "PLC programmer" } ],
  "tags": [ { "category": "FEATURE", "name": "Safety" } ],
  "phases": [
    { "ref": "engineering", "name": "Engineering", "children": [
      { "ref": "programming", "name": "Programming", "startDate": "2027-02-01", "finishDate": "2027-03-26", "workingDurationMinutes": "19200" } ] },
    { "ref": "fat", "name": "Factory acceptance test", "workingDurationMinutes": "4800" }
  ],
  "scope": { "ref": "project-root", "type": "GROUP", "title": "Example palletising cell", "children": [
    { "ref": "controls", "type": "GROUP", "title": "Controls", "outlineCode": "1", "children": [
      { "ref": "safety-interlocks", "type": "WORK_PACKAGE", "title": "Safety interlocks and light curtain muting",
        "outlineCode": "1.1", "discipline": "Automation",
        "tags": [ { "category": "FEATURE", "name": "Safety" } ],
        "resources": [ { "resourceType": "PLC", "phase": "programming", "percent": "50" } ],
        "estimate": {
          "model": "direct_hours",
          "inputs": { "directEffortHours": "48", "commercialMode": "FIXED", "commercialBufferRate": "0.15" },
          "phaseAllocation": { "mode": "HOURS", "rows": [
            { "phase": "programming", "value": "40" }, { "phase": "fat", "value": "8" } ] },
          "rationale": "Comparable to an earlier safety package, plus muting." } } ] } ] }
}
```

## 9. Self-check before you answer

- [ ] One `json` block; `format` and `formatVersion` are exact.
- [ ] `scope` is one root `GROUP` object containing everything else.
- [ ] Every number is a string with a dot decimal separator and no unit.
- [ ] Every `ref` is unique; every referenced key and phase is declared; no unintended vocabulary collisions.
- [ ] Groups have no estimate or resources; work packages have no children.
- [ ] Allocations preferably target leaf phases and add up to exactly 100% or exactly the hours.
- [ ] Every resource percentage is above 0 and has a phase.
- [ ] `FIXED` estimates have a decimal `commercialBufferRate` (`"0.15"`, not `"15"`); `EFFORT_DRIVEN` estimates have none.
- [ ] Assumptions and open questions are in `reviewNotes`, not hidden in numbers.

The `"application": "ScopeSigma"` token and `scopesigma.project-transfer` format identifier are the required v0.4.0 identifiers. Earlier product identifiers are unsupported; the download suffix is `.scopesigma.json`.

Format 1.2 adds optional `actualEffortHours` on work packages: null or non-negative plain decimal hours (12 integer digits, up to 6 decimal places). Groups cannot carry it. Import still reads 1.0 and 1.1; an absent key keeps existing actual effort during refresh and starts blank in a new project.

Format 1.3 adds the built-in PERT model. Import and refresh still read versions 1.0–1.2 for their supported fields and models.

Format 1.4 adds optional work-package completion. Import and refresh still read versions 1.0–1.3.

Format 1.5 adds the built-in Service and Admin duration models (ADR-108). Import and refresh still read versions 1.0–1.4.
