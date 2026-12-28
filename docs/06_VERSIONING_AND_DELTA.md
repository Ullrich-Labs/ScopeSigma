# 06 — Versioning, Baselines, and Delta Analysis

## D-113 vocabulary history (ADR-059)

Every sequence-pinned read resolves vocabulary labels from the latest definition revision
at or before that sequence, falling back to immutable originals. Baseline labels therefore
stay exact after a rename. Resolution is batched per vocabulary kind. Comparisons group
by stable id, carry side-specific labels, and display B's label with `called "A label" in
<A baseline name>` when different, even when the choice is unused on one side. A missing
B definition falls back to A. Rename and retirement change no amounts or scope membership.
Item History currently renders vocabulary references as technical IDs; it does not resolve
or render labels from current definitions.

## D-089 phase context (ADR-045, M7 maintenance)

Working allocations and resource assignments resolve their stable phase at the single
pinned project sequence. Saved phase revision IDs remain immutable provenance. A phase
name/date/duration edit creates no dependent revisions; working labels, dates and demand
refresh together. Duration alone never rescales allocation hours or any effort metric.
Numeric demand is independent FTE units × recorded working minutes / 60; missing duration
is unknown, zero is zero, and qualitative requirements have no numeric contribution.
Buckets use resource type + stable phase. Unchanged association values retain saved pins,
even when forms observe a newer context; added/changed associations with stale phase
context return 409. Owner revision conflicts still apply.

Existing baselines use immutable `LEGACY_PINNED` interpretation, including mixed saved
revisions of one phase. New baselines explicitly use `CAPTURED_PHASE` and resolve through
exact captured phase membership. Neither reads live pointers. Comparison rows group by
stable resource/phase with readable A/B revision, date and duration annotations. Exact
legs remain evidence; labels do not contain revision UUIDs. A legacy leg also exposes a
non-authoritative companion using its own baseline's captured phase. The reconciling
bridge is `L_A + E_A + (C_B − C_A) − E_B = L_B`, where `E = C − L` is the legacy pinning
effect. Unknown durations stay unknown. Pre-A pinning has no invented interval Change Set.
The UI, resource CSV and Markdown report expose the same bridge and resolution modes.

Historical working-sequence views (including pre-upgrade sequences) visibly state that
demand is re-resolved and may differ from what appeared then; baselines are the formal
historical record. The Scope tab's FTE popover identifies the effective phase Change Set,
reason and sequence. Raw individual revision history still shows its saved pins.
Current-state reads omit phases whose latest revision is retired. Baseline membership
keeps the exact revision, including its lifecycle and milestone fields. Progress
hides rows for removed phases and keeps the selected baseline’s totals and effort chart. See [ADR-045](adr/ADR-045-phase-allocations-follow-current-phase-revision.md)
and [ADR-112](adr/ADR-112-phase-retirement-and-milestones.md).

## Historical model

ScopeΣ separates:

- stable entity identity;
- immutable entity revision;
- Change Set context;
- formal project baseline;
- audit event.

The same work package UUID remains stable through title changes, renumbering, and moves.

## Revision creation

A new revision is created for any material change to:

- title, description, code, parent, order, type, discipline, status, or lifecycle;
- tags, dimensions, or resource requirements;
- estimate model/version, inputs, components, totals, overrides, or allocations;
- phase name, hierarchy, date, duration, calendar, notes, or source reference.

A revision that changes only one field carries forward all unchanged owned state:

- scope tags, dimensions, and resource requirements;
- estimate components, lookup references, and phase allocations;
- phase source metadata.

Carry-forward is explicit in the application service and covered by tests.

## Change Sets

Every material mutation belongs to a Change Set.

Minimum reason codes:

```text
NEW_CUSTOMER_REQUIREMENT
CLARIFIED_SCOPE
MISSING_SCOPE_ADDED
SCOPE_REMOVED
ARCHITECTURE_CHANGE
ADDITIONAL_INTERFACE
SAFETY_REQUIREMENT
REUSE_ASSUMPTION_CHANGED
TESTING_STRATEGY_CHANGED
DOCUMENTATION_REQUIREMENT
ESTIMATION_CORRECTION
MODEL_OR_LOOKUP_CHANGE
PHASE_ALLOCATION_CHANGED
STRUCTURAL_REORGANISATION
LEGACY_IMPORT
OTHER
```

Any hours-changing Change Set requires:

- reason code;
- internal reason;
- optional customer-safe explanation.

A source import uses one or more import Change Sets with the source filename/checksum and mapping version.

## Refresh import

[ADR-056](adr/ADR-056-refresh-import-into-existing-project.md) adds **Refresh from file**
in Edit mode. Start from the project's own export, preserve its `source` and existing refs,
and review the three-way comparison against the export sequence. ScopeΣ changes that
the file leaves untouched stay; conflicting units need an explicit File or ScopeΣ choice.

One atomic mutation creates one closed `REFRESH` Change Set (`MANUAL`, with the file SHA-256
reference), one audit event and one receipt. Each changed scope item, phase or estimate gets
one immutable revision; unchanged entities get none. Omitted scope subtrees and their active
estimates retire with `SCOPE_REMOVED`, including listed local additions when File wins an
existence conflict. Retirement is terminal. Stored estimate evidence and unchanged association
pins are carried forward exactly. Existing baselines remain unchanged; new baselines and
Delta compare the refreshed working state through the usual exact revisions.

Import, refresh and historical Legacy workbook import (retired, D-167) Change Sets are closed at insert with equal creation
and closing timestamps (ADR-062, ADR-063). Older file Change Sets are also ineligible for manual
edits, identified by their creation-sequence audit event without rewriting stored history. Manual
edits need another Change Set: select an existing one or create one with a reason.

The preview shows changes, kept local values, conflicts, totals and retirement warnings.
Select all other warnings excludes retirement and refresh-overlap warnings; each requires its
own tick. Similar-name warnings remain included. Import's Select all warnings is unchanged.
Its sequence, bytes, effective resolutions and write plan bind the commit.
A file whose base precedes a committed refresh gets W12 even if it adds no items (D-131 / ADR-071).
The base is only checked for plausibility, so W13 always needs acknowledgement. Export again
after each refresh; the same file cannot be applied twice. Legacy workbook refresh remains deferred.

## Baseline creation

V0 baselines are:

- whole-project;
- immutable;
- unique per `snapshot_sequence`;
- created only from a fully valid active project state.

Baseline creation captures exact:

- active scope-item revisions;
- active estimate revisions;
- active phase revisions.

Owned tags, dimensions, resource requirements, components, lookup references, and phase allocations are included through those revisions.

There are no V0 baseline exceptions. Fix the project state and create the baseline again.

## Baseline comparison classification

Compare stable IDs first.

### Scope items

| Condition | Classification |
|---|---|
| only in B | Added |
| only in A | Removed |
| same ID, parent changed | Moved |
| same ID, title changed | Renamed |
| same ID, outline code changed | Renumbered |
| same ID, other revision content changed | Modified |
| same exact revision | Unchanged |

One item may be moved, renamed, renumbered, and numerically changed in the same comparison. Do not force these into one exclusive label.

### Estimates and components

For the same work package, pair components by fully qualified `component_key`.

Report:

- component added;
- component removed;
- component value changed;
- calculator model/version changed;
- lookup version changed;
- override introduced/removed/changed;
- phase allocation changed;
- estimate replaced.

If an estimate is retired and replaced on the same work package, compare components by work package + component key where keys still match and report `ESTIMATE_REPLACED`. Unmatched keys remain add/remove.

No generic cross-family component-compatibility registry is required in V0.

## Comparison metrics

The user can compare these stored metrics where present:

```text
EXPECTED_EFFORT
CONTINGENCY
EXPECTED_PLUS_CONTINGENCY
COMMERCIAL_BUFFER
QUOTED_EFFORT
```

Default is `EXPECTED_EFFORT` unless the user selects another metric.

Phase-level comparison supports only metrics that are actually phase allocated. Commercial buffer is unavailable at phase level in V0.

## Hierarchy rollups

Groups are pure rollups:

```text
group total = sum of active descendant work-package values
```

There are no additive group estimates in V0, so no parent/child double-count ambiguity exists.

For a stable group present in both baselines:

```text
delta = total of its subtree in B - total of its subtree in A
```

If a work package moves, its value leaves the old ancestor branch and enters the new ancestor branch. The project total remains unchanged unless the work package value also changes.

For nodes added or removed, show the total under the relevant baseline path.

## Display codes and customer-visible hierarchy

Comparison is never keyed by PSP/WBS code. Reports display:

```text
Baseline A code/path
Baseline B code/path
stable item identity
```

A renumbered or moved item receives an explicit banner. If a customer-visible code points to a different stable subtree between baselines, the report warns that code-based comparison is unsafe.

## Exact reconciliation

For the selected metric:

```text
project total in B - project total in A
= sum of all work-package metric contributions
```

Hierarchy and driver summaries are views over the same contribution set. They may not invent a balancing “Other” residual.

Where the legacy workbook applies business rounding before aggregation, Prompt 01 must define the authoritative stored metric and the explicit rounding adjustment required to reproduce it. Any rounding contribution is named `ROUNDING_ADJUSTMENT`; it is never hidden.

## Driver attribution

System-derived driver categories include:

- added scope;
- removed scope;
- value/input change;
- model-version change;
- lookup-version change;
- override change;
- phase-allocation change;
- moved in;
- moved out;
- commercial-buffer change;
- rounding adjustment.

The Delta Analysis may also group contributions by:

- Change Set reason;
- hierarchy branch;
- discipline;
- tag;
- project dimension such as Machine;
- resource type, pinned phase, and independent FTE demand;
- phase;
- calculator profile.

Sort major drivers by absolute contribution while preserving sign.

### Canonical ledger and attribution contract for M5

Build exactly one signed ledger per metric from immutable baseline membership. A work
package/component contributes its stored A amount with a negative sign and its stored
B amount with a positive sign; absent or retired membership contributes zero. Keep
stable identity, component key, side, revision, path, labels, and amount on each leg.
Pairing the legs gives the work-package net change. Summing all legs gives B minus A.
Do not recalculate old estimates with the current model to obtain the delta.

Branch summaries route A legs to A ancestors and B legs to B ancestors. Thus a move
posts an exit and an entry even when its project net is zero. A move combined with a
value change uses the actual old and new amounts once each. Root reconciliation always
uses this same ledger. Rename/renumber classifications carry no additional hours.

The exclusive project numerical driver is assigned to each paired contribution in
this order: ADDED_SCOPE, REMOVED_SCOPE, then the changed estimate cause. A single changed
cause can be MODEL_CHANGE, LOOKUP_CHANGE, INPUT_CHANGE, or OVERRIDE_CHANGE; two or more
use COMBINED_ESTIMATE_CHANGE and retain all cause labels. A stored rounding component
uses ROUNDING_ADJUSTMENT. Labels describe concurrent changes, not causal amounts.
Do not split an interacting change into invented additive cause values. Change Set
reasons remain descriptive context when several intervening revisions contributed.

Machine/discipline summaries are exclusive per side and include an explicit unassigned
bucket. Tags can overlap: each tag is a filtered view of the same signed legs, labelled
NON_ADDITIVE. Never sum tag subtotals into the project total or describe all tagged
effort as removable savings. Mutually exclusive classifications require an approved
allocation rule before they may be presented as an additive partition.

Phase allocation changes use a separate signed allocation ledger keyed by stable phase
identity and target. Rephasing can have zero project effort delta. Commercial buffer
has no phase ledger in V0. Resource demand uses a separate resource/phase/pinned-version
ledger for assignment units and, where known, duration-derived hours. Never add FTE or
resource-demand hours to engineering effort; sequential phase FTE is not simultaneous
headcount. Missing authoritative duration remains unknown.

Acceptance cases include overlapping tags; move plus value change; model plus inputs
plus override; phase-only change; a named rounding component; and a resource assignment
or phase-version change. Every additive summary must drill to its exact ledger legs.

## Customer explanation

The customer report follows [ADR-055](adr/ADR-055-customer-delta-report.md) (D-109): a
pure read model selects and labels existing comparison amounts for printable HTML,
browser PDF and XLSX. It preserves A → B direction, explains
hierarchy and reason overlap, prints material limitations, and uses a strict field
allowlist with internal reasons included only by explicit choice. The Markdown
evidence report remains unchanged. Under [ADR-119](adr/ADR-119-customer-report-company-logo.md)
(D-225), summary, chart and table figures display whole hours rounded half away from zero.
Totals and changes use the exact ledger values before rounding. A nonzero change that
rounds to zero appears as `+<1` or `−<1` in the report. The Excel download stores numeric
values at their original precision in the file and applies whole-hours formats.
An administrator can add one installation logo to the report header for screen and print/PDF.

The system can deterministically produce a factual summary such as:

```text
Automation increased by 2,000 h:
+720 h added safety scope
+510 h changed work-package sizes and base estimates
+420 h additional machine testing
+280 h lower reuse assumptions
-90 h removed obsolete scope
+160 h other named changes
```

Every line links to exact work packages/components. The application may format stored facts into prose, but V0 does not use generative AI.

## History view

Item history shows:

- revision number;
- timestamp;
- local actor and assurance;
- Change Set;
- changed fields;
- previous and new values;
- source/import context;
- baseline inclusion.

Audit events support navigation, but the immutable revisions are the historical source of truth.

### Bounded revision detail contract (ULL-31 / BP5.1)

The item-detail query retains the existing summary fields and adds exact stable
`entityId`, revision actor ID and `LOCAL_UNVERIFIED` assurance, `previousRevision`
(ID, revision number, project sequence), and `comparison` (`CREATION` or
`REVISION`). Each entry's `fields` contains a named field, `status`, and `previous`
and `next` values. `changedFields`, `carriedForwardFields`, and `incompleteFields`
make the three outcomes explicit. Creation has no previous revision; a missing
previous value (`present: false`) is distinct from a stored null. `UNCHANGED`
means previous equals next: `previous` retains `present` and truncation flags but
omits `value` and `preview`; read the carried-forward content from `next`.

These are adjacent **entity revision** comparisons: the nearest earlier immutable
revision of the same stable scope item or estimate is compared with the displayed
revision, even when its predecessor falls outside the returned history window.
Replacing an estimate starts a new stable estimate's creation history; it is not
compared with the retired estimate. Baseline comparisons continue to compare exact
whole-project memberships and can differ from intervening revision comparisons
(for example, a title changed and then restored). No audit reconstruction or
calculator execution supplies history values.

Scope fields include placement, display fields, lifecycle/retirement reason, tag
IDs, dimension/value IDs, and resource assignments with exact phase revision pins
and independent FTE units. Estimate fields include validated inputs, model version
ID, lookup version IDs, stored totals, components and overrides, warnings/trace,
and allocations including basis, hours and exact phase revision pins. Decimal
amounts stay strings. Association comparison excludes new association row IDs and
owning revision IDs, retaining semantic content and sort order. A title-only edit
therefore explains copied assignments/tags/dimensions as carried forward. Existing
Change Set, revision timestamp, source reference and actor context remain attached
to each exact revision; assurance is attribution, not authentication.

Bounds are defined by `HISTORY_LIMITS` in the shared DTO contract:

- Return the newest **50 revisions total** across scope and estimate history at or
  before the pinned project sequence, ordered by sequence descending, kind ascending
  ("Estimate" before "Scope"), then revision ID descending. `historyWindow` reports
  `limit`, `hasMore`, `oldestSequence` (retained for compatibility), and `oldestKey`:
  `{ sequence, kind, revisionId }` from the last returned row, or null for empty
  history. One extra row detects overflow and is not part of `oldestKey`. A future
  page must continue strictly after this full key in the same order: a lower
  sequence, or at equal sequence a greater kind, or at equal sequence and kind a
  lower revision ID. `oldestSequence` alone cannot distinguish tied rows. This
  contract offers a fixed recent window; older history pagination and rendering
  remain outside ULL-31 (UI work is ULL-32).
- Each before/after JSON representation is capped at **2,048 PostgreSQL text
  characters** before transfer. Complete values use `value`; oversized values use
  a possibly incomplete JSON `preview`, `value: null`, and `truncated: true`.
  Do not parse a truncated preview as JSON. Scalar equality uses full stored JSONB
  before clipping, so identical previews do not hide a later difference. Summary
  and provenance strings have the same cap and named `metadataTruncated` flags;
  UUID identities and sequence numbers are never shortened.
- UNCHANGED fields transfer and serialize their content once. With at most 15
  fields and five capped summary/provenance strings per revision, the worst-case
  capped content is `50 × (15 × 2 + 5) × 2,048 = 3,584,000` characters when all
  fields need both sides; an all-UNCHANGED window uses at most
  `50 × (15 + 5) × 2,048 = 2,048,000` characters (about 3.58 MB and 2.05 MB for
  ASCII before JSON escaping). These figures exclude the fixed JSON envelope.
  Allowing six UTF-8 bytes per character for JSON escaping and under 500,000 bytes
  for fixed keys, IDs, flags and field-name lists gives a conservative serialized
  **history-only bound below 22.1 MB**, or **12.8 MB** for all-UNCHANGED fields.
  This is not a byte-size cap on baseline labels or the entire detail response.
- Inspect at most **100 entries per association collection per owned revision**,
  plus one overflow probe, in stable key order. An overflowing before or after
  collection sets `collectionTruncated` and field status `INCOMPLETE`. It is never
  reported as unchanged or as a complete change. Payload clipping alone does not
  prevent a complete comparison of a collection within this entry bound. There
  are 13 named scope fields and 15 named estimate fields, with three association
  collections per kind; field count cannot grow with input JSON keys.
- Return at most **50 baseline inclusion rows**, with `baselinesWindow.hasMore`.
  The selected calculation is fetched independently by its exact revision ID, so
  it remains available when that estimate is outside the recent history window.
- History content/provenance use **one set-based SQL statement**, including all
  predecessors and associations, in a read-only transaction with a local **5-second
  statement timeout**. It does not issue a database round trip per revision. At
  most 51 displayed/probe revisions and 51 predecessors own association reads;
  predecessor and collection lookups use existing owner-prefixed indexes. Candidate
  estimate selection may still inspect unrelated project history: the timeout is
  an execution-time cap, not a claim of constant scanned rows or proven planner
  performance. Every revision, association and Change Set lookup is project scoped.

These bounds cover the new history payload and baseline row count. Existing
project snapshot, selected item and selected calculation payloads retain their
existing behavior; the entire item-detail response is not newly size capped.
ULL-31 adds no schema migration and changes no immutable revisions, baselines,
published calculator behavior, or UI rendering. ULL-32 / BP5.2 consumes this DTO in
the item Details pane: semantic before/after tables, collapsed carried-forward values
read from `next`, selectable exact identities, indented stored JSON with distinct
sentinel labels, explicit partial/incomplete labels,
and notices for hidden older revisions and baseline membership. It adds no paging
or writes to historical state.

## Splits and merges

V0 reports a split or merge as explicit removals and additions unless the user records explanatory text in the Change Set. Dedicated lineage data and UI are deferred.
