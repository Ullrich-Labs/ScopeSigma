# 04 — V0 Domain and Data Model

## D-113 vocabulary definitions (ADR-059, M7 maintenance)

Tags, dimension values and resource types have immutable originals and immutable
sequence-stamped definition revisions (`tag_revisions`,
`project_dimension_value_revisions`, `resource_type_revisions`); stable rows mirror the current label, lifecycle
and nullable revision pointer. Technical keys, tag categories, dimensions and sort order
stay fixed. Rename and terminal retirement each use one Change Set mutation. Existing
retired assignments may carry forward per item (resources: per type across phases);
new assignments are rejected. No association trigger or baseline membership is added.

## D-089 phase context (ADR-045, M7 maintenance)

Working associations retain both `phase_id` and saved `phase_revision_id`. The latter
is provenance; working reads resolve the latest phase at their pinned project sequence.
Immutable `baselines.phase_resolution_mode` is mandatory without a default:
`LEGACY_PINNED` preserves old saved-pin interpretation; new `CAPTURED_PHASE` baselines
resolve through exact phase membership. No historical revision, association, membership
or seal is rewritten. Existing composite FKs and immutable/sealing guards remain intact.
Resource buckets use stable resource/phase identity except explicit legacy aggregation.
See [ADR-045](adr/ADR-045-phase-allocations-follow-current-phase-revision.md) and document 06.
This supersedes earlier working-state saved-pin interpretation below.

## General rules

- Every project-scoped table contains `project_id`.
- Foreign keys between project-scoped tables include `project_id`.
- `project_id` is immutable.
- Every stable entity has a current revision pointer and mirrored current lifecycle where relevant.
- Every revision is immutable and has `revision_number`, `project_sequence`, `change_set_id`, actor, assurance, and timestamp.
- A transaction creates at most one revision per stable entity and project sequence.
- Numeric precision and scale are frozen only after Prompt 01 documents the source behavior.

## Core entities

### users

V0 stores local actor identities:

```text
id UUIDv7 PK
external_key TEXT UNIQUE
name TEXT NOT NULL
identity_source LOCAL
created_at TIMESTAMPTZ
```

Attribution rows also store `actor_assurance = LOCAL_UNVERIFIED` so later Entra identities cannot be confused with V0 identities.

### projects

```text
id UUIDv7 PK
code TEXT UNIQUE
name TEXT NOT NULL
status ACTIVE | ARCHIVED
change_sequence BIGINT NOT NULL DEFAULT 0
created_by UUID
created_at TIMESTAMPTZ
updated_at TIMESTAMPTZ
```

### project_mutation_requests

Provides idempotency for client retries:

```text
project_id UUID
request_id UUID
command_type TEXT NOT NULL
request_payload_json JSONB NOT NULL
status COMMITTED
result_entity_type TEXT
result_entity_id UUID NULL
committed_sequence BIGINT
created_at TIMESTAMPTZ
PRIMARY KEY (project_id, request_id)
```

Only committed receipts are retained in V0. A rollback leaves no receipt.

### change_sets

```text
id UUIDv7 PK
project_id UUID
created_sequence BIGINT
code TEXT NULL
reason_code TEXT NOT NULL
internal_reason TEXT NOT NULL
customer_explanation TEXT NULL
source_type MANUAL | LEGACY_IMPORT | SYSTEM
source_reference TEXT NULL
created_by UUID
actor_assurance LOCAL_UNVERIFIED | ENTRA_VERIFIED
created_at TIMESTAMPTZ
closed_at TIMESTAMPTZ NULL
```

Any Change Set that changes hours requires a meaningful reason code and internal reason.

## Scope hierarchy

### scope_items

Stable identity:

```text
id UUIDv7 PK
project_id UUID
current_revision_id UUID
lifecycle_state ACTIVE | RETIRED
created_at TIMESTAMPTZ
```

### scope_item_revisions

```text
id UUIDv7 PK
project_id UUID
scope_item_id UUID
revision_number INTEGER
project_sequence BIGINT
node_type GROUP | WORK_PACKAGE
parent_scope_item_id UUID NULL
sort_order INTEGER NOT NULL
outline_code TEXT NULL
title TEXT NOT NULL
description TEXT NULL
discipline TEXT NULL                     -- D-208: legacy free text, kept for history; new revisions write NULL
department_id UUID NULL                  -- D-208: Department/Expertise of the same project; WORK_PACKAGE only
status_code TEXT NULL
actual_effort_hours NUMERIC(18,6) NULL   -- D-168: WORK_PACKAGE only, >= 0; recorded running total, never read by calculators (D-020)
lifecycle_state ACTIVE | RETIRED
retired_reason CREATED_IN_ERROR | SCOPE_REMOVED | REPLACED NULL
change_set_id UUID
created_by UUID
actor_assurance ...
created_at TIMESTAMPTZ
UNIQUE(project_id, scope_item_id, revision_number)
UNIQUE(project_id, scope_item_id, project_sequence)
```

### Hierarchy invariants

- Root is a `GROUP` with no parent.
- `GROUP` may have children and may not own an active estimate.
- `WORK_PACKAGE` is a leaf in the current tree.
- Parent and child belong to the same project.
- No cycles.
- No active item has a retired ancestor.
- A move to a retired parent/branch is rejected.
- Retirement is terminal in V0.
- Retiring a group is performed through one atomic `Retire Scope Subtree` operation.
- A whole-project baseline is ancestor-closed by construction.
- Only a `WORK_PACKAGE` revision may record actual effort (D-168); a group shows the rollup of
  its active descendants' recorded values and says when that rollup is partial.

## Tags and project dimensions

### tags

```text
id UUIDv7 PK
project_id UUID
category TEXT NOT NULL
name TEXT NOT NULL
normalized_name TEXT NOT NULL
UNIQUE(project_id, category, normalized_name)
```

### scope_item_revision_tags

```text
project_id UUID
scope_item_revision_id UUID
tag_id UUID
PRIMARY KEY(project_id, scope_item_revision_id, tag_id)
```

### dimensions and values

```text
project_dimensions(id, project_id, key, name, value_type, is_multi_value)
project_dimension_values(id, project_id, dimension_id, key, label, sort_order)
scope_item_revision_dimension_values(project_id, scope_item_revision_id, dimension_id, value_id)
```

V0 supports controlled single/multi-select dimensions needed by the supplied project. It does not include a generic custom-field designer UI.

## Department/Expertise — D-208 / ADR-109

Each project keeps one controlled Department/Expertise list (vocabulary pattern of ADR-059):

```text
departments(
  id UUIDv7 PK, project_id UUID, name TEXT, original_name TEXT,
  converted_from TEXT NULL,      -- migration 0032 only: the free-text discipline it came from
  lifecycle_state ACTIVE | RETIRED, current_revision_id UUID NULL, sort_order INTEGER,
  UNIQUE(project_id, converted_from)
)  -- names are unique per project after trimming and case folding (application check)
department_revisions(id, project_id, department_id, change_sequence, change_set_id,
  name, lifecycle_state, created_by, actor_assurance, created_at)
```

Every work package needs one active entry when it is created or its entry changes; a retired
entry stays valid where it is already used. Groups never carry one. New projects start with
Project Management, Engineering, Software, Testing and Service.

## Resource demand assignments — accepted M1 addition

Resource need is not an ordinary tag when it carries an FTE quantity. Under accepted
D-044, V0 adds a controlled project vocabulary and revision-owned,
phase-scoped assignments equivalent to:

```text
resource_types(
  id UUIDv7 PK,
  project_id UUID,
  key TEXT,
  name TEXT,
  sort_order INTEGER,
  UNIQUE(project_id, key)
)

scope_item_revision_resource_assignments(
  id UUIDv7 PK,
  project_id UUID,
  scope_item_revision_id UUID,
  resource_type_id UUID,
  phase_id UUID NULL,
  phase_revision_id UUID NULL,
  assignment_units NUMERIC(9,4) NULL,
  sort_order INTEGER
)
```

Resource-type keys and sort order stay fixed. Names and terminal retirement are
revisioned under ADR-059; historical reads retain the as-of name. Requirements obey:

- only `WORK_PACKAGE` revisions may own resource assignments;
- several resource types may be assigned;
- `assignment_units` is an FTE quantity: `0.2` displays as `20%`, `1` as `100%`, and
  `2` as `200%`;
- every quantitative assignment is independent and positive; assignments are never
  required to total 100%;
- a quantitative assignment pins the phase revision over which its FTE demand applies;
  repeat the resource type for each phase when its demand changes over time;
- a null quantity is a qualitative requirement and is excluded from numeric FTE totals;
- FTE demand for a resource type and phase is the exact sum of its assignment units;
- resource-demand hours may be calculated as `assignment_units * approved phase
  working hours`, but only when that working duration/calendar is authoritative;
- calculated resource-demand hours do not overwrite or silently reconcile the legacy
  expected-effort or commercial metrics;
- unchanged assignments are carried forward explicitly to a new scope revision;
- resource changes participate in Change Sets, baselines, and delta reporting.

This is compatible with the core Microsoft Project interpretation of assignment units,
but it does not claim individual-resource calendars, availability, automatic scheduling,
or resource leveling. Work-package phase allocations and FTE demand remain distinct:
the former describe estimated hours, while the latter describes required staffing over
time. Reports may compare them but must not silently force them to reconcile.

The current workbook's `Owner` column contains department-like source ownership and is
not sufficient evidence for PLC/SW/Admin FTE assignments. It remains import provenance
unless a separate approved resource mapping is supplied.

## Calculation definitions

### calculation_model_families

```text
id UUIDv7 PK
key TEXT UNIQUE
name TEXT
```

V0 parity families are proposed as `legacy_psp` and `direct_hours`. Other source-sheet
families are deferred under ADR-015 and require separate approved evidence before being
added.

### calculation_model_versions

```text
id UUIDv7 PK
family_id UUID
version TEXT
status DRAFT | PUBLISHED | RETIRED
input_schema_json JSONB
component_manifest_json JSONB
rounding_manifest_json JSONB
implementation_reference TEXT
published_by UUID NULL
published_at TIMESTAMPTZ NULL
UNIQUE(family_id, version)
```

Published content is immutable. `PUBLISHED -> RETIRED` may change only status metadata.

### lookup sets

```text
lookup_sets(id, key, name)
lookup_set_versions(id, lookup_set_id, version, status, published_by, published_at)
lookup_entries(id, lookup_set_version_id, key, input_json, output_json, sort_order)
```

Published lookup versions and entries are immutable. Corrections create a new version.

## Post-V0 configured calculators (D-166 / ADR-088, #110)

Global families/versions also support the strict `component-build-up-v1` format. This is the post-V0
extension in [ADR-088](adr/ADR-088-installation-wide-configured-calculators.md), not an expansion of frozen V0.
`calculation_model_versions` adds nullable `configured_definition_json` and nonnegative `draft_revision`
(default 0 for existing built-ins, positive for configured versions). The complete definition includes the
engine identifier, version-specific display name, description, components/quantity units and bounds,
applicable enumerated factors, contingency default and independently expected worked examples. Generated
input/component/rounding manifests and the implementation reference are pinned alongside it.

`calculator_definition_events` is an append-only global attribution/receipt record: UUIDv7 id, exact model
version, unique request UUID, operation (`create`, `save`, `validate`, `publish`), command/result JSON,
actor ID, `LOCAL_UNVERIFIED` assurance, captured actor name and timestamp. It does not replace the version
row as authority and is not a project Change Set. Saving uses the expected draft revision; publication
revalidates that locked saved revision, stamps publisher/time and freezes every content field. Drafts
cannot own estimates. Publication never advances a project sequence or changes an estimate/baseline.
The database guard prevents built-in/configured identity changes in either direction, including configured drafts.
A stored configured definition must be a JSON object whose `engine` is `component-build-up-v1`; the CHECK rejects any other JSON value (0023, #198).

No project ownership or elevated role exists. Any named local profile in Edit mode can author/self-publish;
this is attribution, not authentication. Individual application still follows the project write protocol,
with exact model-version and input pins. Existing built-in rows, immutable estimates and baseline membership
are unchanged by migration `0019`. The new table and guards participate in full backup/recovery and the
schema-integrity manifest. Project transfer of configured methods is explicitly unsupported.

## Estimates

### estimates

```text
id UUIDv7 PK
project_id UUID
scope_item_id UUID
current_revision_id UUID
lifecycle_state ACTIVE | RETIRED
created_at TIMESTAMPTZ
```

A partial unique constraint permits at most one active estimate per work package. An active estimate may belong only to an active `WORK_PACKAGE`.

### estimate_revisions

```text
id UUIDv7 PK
project_id UUID
estimate_id UUID
scope_item_id UUID
revision_number INTEGER
project_sequence BIGINT
model_version_id UUID
inputs_json JSONB
expected_effort_hours NUMERIC(...)
contingency_hours NUMERIC(...)
commercial_buffer_hours NUMERIC(...)
quoted_effort_hours NUMERIC(...)
calculation_trace_json JSONB
warnings_json JSONB
override_summary TEXT NULL
lifecycle_state ACTIVE | RETIRED
retired_reason CREATED_IN_ERROR | SCOPE_REMOVED | REPLACED NULL
change_set_id UUID
created_by UUID
actor_assurance ...
created_at TIMESTAMPTZ
UNIQUE(project_id, estimate_id, revision_number)
UNIQUE(project_id, estimate_id, project_sequence)
```

The exact `NUMERIC(p,s)` definition is set from the approved legacy mapping. No hash-time rounding exists in V0.

### estimate_revision_lookup_versions

```text
project_id UUID
estimate_revision_id UUID
lookup_set_version_id UUID
PRIMARY KEY(project_id, estimate_revision_id, lookup_set_version_id)
```

### estimate_components

```text
id UUIDv7 PK
project_id UUID
estimate_revision_id UUID
component_key TEXT NOT NULL
label TEXT NOT NULL
metric_category EXPECTED | CONTINGENCY | COMMERCIAL_BUFFER
hours NUMERIC(...)
source_kind CALCULATED | DIRECT_INPUT | MANUAL_OVERRIDE
is_overridden BOOLEAN NOT NULL DEFAULT FALSE
override_reason TEXT NULL
trace_json JSONB NULL
sort_order INTEGER
UNIQUE(project_id, estimate_revision_id, component_key)
```

`component_key` is a stable fully qualified calculator output key such as:

```text
legacy_psp/base_engineering
direct_hours/direct_effort
```

A new estimate revision carries forward unchanged components by `component_key`.

## Phases

### phases

```text
id UUIDv7 PK
project_id UUID
current_revision_id UUID
created_at TIMESTAMPTZ
```

### phase_revisions

```text
id UUIDv7 PK
project_id UUID
phase_id UUID
revision_number INTEGER
project_sequence BIGINT
parent_phase_id UUID NULL
external_source TEXT NULL
external_id TEXT NULL
phase_code TEXT NULL
name TEXT NOT NULL
sort_order INTEGER
start_date DATE NULL
finish_date DATE NULL
working_duration_minutes NUMERIC NULL
calendar_name TEXT NULL
lifecycle_state ENUM(ACTIVE, RETIRED) DEFAULT ACTIVE
ends_with_milestone BOOLEAN NOT NULL DEFAULT FALSE
milestone_label TEXT NULL
notes TEXT NULL
change_set_id UUID
created_by UUID
actor_assurance ...
created_at TIMESTAMPTZ
UNIQUE(project_id, phase_id, revision_number)
UNIQUE(project_id, phase_id, project_sequence)
```

The active phase hierarchy must be acyclic. Phase removal creates a terminal revision and moves its direct children to its parent in the same project sequence. Current allocations and resource assignments must be moved or cleared before removal. The milestone takes its date from the finish date. Its optional stored label is trimmed and at most 12 characters.

### phase_allocations

Immutable children of an estimate revision:

```text
id UUIDv7 PK
project_id UUID
estimate_revision_id UUID
allocation_target_key TEXT
phase_id UUID
phase_revision_id UUID
basis_type HOURS | PERCENT
basis_value NUMERIC(...)
resolved_hours NUMERIC(...)
sort_order INTEGER
UNIQUE(project_id, estimate_revision_id, allocation_target_key, phase_id)
```

Constraints:

- `phase_revision_id` belongs to `phase_id` and the same project;
- `allocation_target_key` exists in the pinned model manifest;
- values are non-negative;
- commercial-buffer components are not phase allocated in V0;
- required allocations reconcile exactly to the component value after model-defined resolution;
- over-allocation is rejected;
- optional incomplete allocations remain explicitly visible as unallocated hours;
- allocations pin the exact phase revision and never silently update when a phase changes.

The accepted source uses the non-additive `EXPECTED_TOTAL` target with `HOURS` basis.
It resolves directly to stored expected-effort hours and never creates another additive
component. If a later approved source version requires percentage resolution, that
version must define its rounding and deterministic residual rule explicitly.

## Baselines

### baselines

```text
id UUIDv7 PK
project_id UUID
name TEXT NOT NULL
version_label TEXT NULL
snapshot_sequence BIGINT NOT NULL
created_by UUID
actor_assurance ...
created_at TIMESTAMPTZ
UNIQUE(project_id, snapshot_sequence)
```

### membership

```text
baseline_scope_item_revisions(project_id, baseline_id, scope_item_id, scope_item_revision_id)
baseline_estimate_revisions(project_id, baseline_id, estimate_id, estimate_revision_id)
baseline_phase_revisions(project_id, baseline_id, phase_id, phase_revision_id)
```

The baseline captures the complete active project state at `snapshot_sequence`. Components, tags, dimensions, and allocations are included transitively through their exact owning revision.

V0 has no baseline exceptions and no subset baselines.

## Audit events

```text
audit_events(
  id, project_id, project_sequence, change_set_id,
  event_type, subject_type, subject_id, subject_revision_id,
  summary_json, created_by, actor_assurance, created_at
)
```

Audit events support navigation and operational review. Immutable revisions remain the authoritative historical state.

## Project visibility and purge evidence (D-102/D-103)

`projects.hidden` is a mutable list-visibility mirror, default false. It is updated
with a sequence bump, its own SYSTEM/OTHER Change Set, an immutable
`PROJECT_VISIBILITY_CHANGED {from,to}` audit event and a mutation receipt. It does
not change baseline content. New guided-tour projects bootstrap with hidden true.

D-107 / ADR-053 removes `admin_settings` in migration 0014. No admin password,
hash or session is stored in PostgreSQL or included in 0014 backups. Install-time
configuration and expiring process-memory sessions gate admin HTTP routes; the
dedicated restricted purge login alone can execute the database purge function.
Historical 0013 backups retain their token digest until forward migration.

`admin_project_purges` is a project-independent,
always immutable log with project identity/name/code/creation time, final sequence,
per-table counts, verified backup reference, actor identity/name/assurance, source
revision, transaction ID and purge time. It has no project FK; its actor references
users. Global rows survive a whole hidden-project purge. See ADR-049 for the narrow
transaction-bound DELETE exemption; no UPDATE exemption exists.

### Operational diagnosis log (D-165)

`diagnostic_events` is a non-project operational table. It stores only action names,
project ids in `subject_project_id` (no foreign key), profile names and the fixed diagnostic facts in ADR-087, never project
content. Rows are not revisions or change sets and do not lock or advance a project.
Retention uses only `diagnostic_events_prune()`; project transfer excludes the log.
