# ADR-088 — Installation-wide configured calculators after V0

**Status:** Accepted product decision, 2026-11-13 (D-166). The owner approved the complete interview for
#76, then instructed “Start implementation. Use openAI
models in fast mode”. Implementation child: #110.
The first assignment prepared records and tickets only. The owner subsequently authorized implementation of #110; implementation and verification progress is recorded in the development handoff.

## Context and timing

At base `db8cf5ea8d6cb920a6e0c9dd37626fb2f31d81e8`, calculators already have global families, immutable
published versions, exact estimate-version pins and stored components/traces. However, executable admission,
inputs and parity replay support only the two maintained built-ins. The Calculators tab pauses Edit mode.
Simply accepting arbitrary published database rows would bypass the executable-artifact checks.

D-152 closed V0 acceptance; D-154/D-155 record the pilot-phase approval and released `v0.1.0` on 2026-11-11.
This is an explicitly scheduled **post-V0 feature**, not an amendment to the frozen V0 specification in
[docs/00](../00_AUTHORITY_AND_V0_SCOPE.md). No new pilot, V0 acceptance, release tag or public publication
approval is granted. Pending original-workbook comparison remains pending. Release/update coordination with
#68 matters once the additive migration ships; it does
not block isolated implementation. Existing released tags/assets are not changed by this task.

## Decision

1. **Global, bounded, core.** Authors configure installation-wide calculator families/versions usable in all
   projects. There is no project owner. This extends [ADR-006](ADR-006-versioned-calculators.md) and supersedes
   [ADR-079](ADR-079-read-only-calculator-version-catalogue.md) decisions 2/4 only for this post-V0 authoring
   slice. It is core under [ADR-083](ADR-083-one-build-switchable-modules-and-slots.md): no optional-module
   framework or new external service. Existing unknown/non-executable rows remain unavailable.
2. **Attribution only.** Any named browser-local profile in Edit mode may create, revise, validate and
   self-publish, including a new version of an existing configured family. No authentication, elevated-user
   restriction or draft ownership restriction is introduced. Preserve `LOCAL_UNVERIFIED`, explicit valid HTTP
   actors and existing origin/input safeguards. Publish is a deliberate action, distinct from Save/Validate.
3. **One fixed engine.** Versioned pure TypeScript engine `component-build-up-v1` evaluates enabled components
   as reference person-hours per declared unit × quantity × the selected multipliers that explicitly list
   that component. Sum expected effort; apply one explicit estimate contingency percentage (0–100%) once.
   Keep expected and contingency separate. Configured methods have commercial buffer zero and quoted effort
   equal to expected + contingency + commercial buffer. No pricing policy or legacy commercial change.
4. **Configuration is data.** Names, stable component keys, reference hours, quantity units/bounds and simple
   enumerated factor choices/applicability are the complete format. Limits: 1–20 components; 0–4 factor
   groups with 1–5 choices each; multipliers 0.1–3; hours/quantities 0–10,000; at most six decimal places and
   explicit integer-only counts. Validate unique keys, nonblank bounded text, finite values, defaults within
   bounds, valid applicability references and existing numeric storage limits. Disabled components contribute
   zero; at least one component is enabled; zero quantity is valid. Unknown inputs and absent/invalid factor
   choices fail. No expressions, code, arbitrary JSON-schema execution, conditional predicates or rules engine.
5. **Validation belongs to the publication.** Each definition declares units, bounds and factor applicability
   and includes at least two independently stated worked examples with expected components, expected total
   and contingency. Examples must replay exactly at storage precision. Decimal arithmetic uses six-decimal
   HALF_UP component storage; stored expected is the sum of stored component values. Round contingency once
   from stored expected and record the raw arithmetic, applicability and rounding/residual decisions. Persist
   engine/format version, complete definition, generated input/component/rounding manifests and example evidence.
   Fixed engine changes need their own version/decision; authoring assumptions within this approved format
   become new immutable publications without changing legacy formulas or requiring a new engine.
6. **Atomic draft/publication writes.** Save drafts with an expected draft revision. Use a global
   `READ COMMITTED` transaction, bounded 2-second lock timeout, family/create serialization and draft-row lock
   before checking that revision. Return 409 for stale save/publish; committed request retries return the same
   result, and reuse with different payload fails. Publication revalidates the locked, exact saved draft; a
   prior successful validation cannot authorize changed content. Stamp publisher/time, freeze complete content
   and append an immutable attributed definition event atomically. Invalid drafts remain unselectable.
   Definitions are global writes as in [ADR-070](ADR-070-built-in-calculators-provisioned-on-project-creation.md),
   with global audit evidence, not invented project Change Sets/sequences. No project row is changed by publishing.
7. **History and application.** A published version is executable by its pinned maintained engine and stored
   complete configuration. A new version is a separate draft, optionally copied from a publication. Never
   rewrite published content or old estimates/baselines, or automatically switch current estimates. Individual
   work-package application follows the existing project-lock, revision, Change Set and phase-allocation
   protocol. Shared admission serves catalogue/editor/commit; historical replay loads the exact saved version,
   never the latest. Legacy PSP and Direct Hours remain available for new estimates and retain all historical
   artifacts, arithmetic and source-evidence limitations.
8. **Authoring interaction.** Keep the existing Calculators tab/catalogue and form primitives; enable its
   authoring actions only in named Edit mode. Guard unsaved definition/input drafts when switching view,
   project or profile, leaving Edit, or starting another action. Published details remain inspectable in View.
   No redesign, new global shortcut or inert future control. Baselines and Plan keep pausing Edit. The bounded
   UI contract and existing tokens/components must be checked before TSX implementation. The owner's task-local
   OpenAI/Fast instruction overrides the usual provider/speed/design routing; it does not remove independent
   calculation/data-integrity and stateful-UI review owned by the parent. This worker starts no subagents.
9. **Compatibility boundary.** The existing project-transfer format admits only built-in inputs and recalculates
   imports with maintained built-ins. Portable configured definitions are outside this slice. Refuse affected
   export/import/refresh clearly before a download/write, with an actionable explanation; never coerce to Direct
   Hours, omit estimates or partially mutate a project. Legacy-only transfers remain unchanged. Whole-database
   backup/recovery must retain exact configured definitions, publication evidence and historical pins.

## PLC starter and acceptance evidence

The first configured method estimates a customer request: hardcoded choice replaced by an HMI-selectable option,
additional sequence collision checks, an alarm/machine parameter, OPC UA/HMI changes, testing both choices and
commissioning. It estimates work, not executable PLC changes. The owner excluded safety assessment entirely.

Provisional references, chosen for this starter without historical data or benchmark claims:

| Component | Person-hours per unit | Unit |
| --- | ---: | --- |
| PLC sequence | 8 | changed sequence |
| Alarms | 1 | alarm |
| Parameters | 1 | machine parameter |
| OPC UA | 2 | changed interface item |
| HMI | 4 | changed HMI view |
| Offline/regression testing | 8 | test package covering both choices |
| Commissioning | 4 | commissioning session |

Quantities default to 1, integer range 0–100. Implementation complexity standard 1 / extended 1.25 affects only
sequence, OPC UA and HMI. Commissioning normal 1 / restricted 1.5 affects commissioning only. Contingency defaults
to 10%, editable explicitly. All components are optional; the demonstration starts with all seven enabled.
Starter creation is an explicit attributed draft action, not publication or provisioning on GET.

With quantity 1 throughout: standard/normal gives expected 28, contingency 2.8 at 10%, quoted 30.8; extended/restricted
gives expected 33.5, contingency 6.7 at 20%, quoted 40.2; commissioning disabled, standard/normal gives expected 24,
contingency 2.4 at 10%, quoted 26.4. Commercial buffer is zero in every example. Parent #76 specifies exact keys
and component outputs. Publication validates these examples; coefficients remain explicitly provisional.

The acceptance demonstration authors/saves/validates/publishes this configuration, uses one publication in two
projects, saves a v1 estimate/baseline, publishes v2 and replays the old estimate unchanged, then exercises Legacy
PSP. Negative cases cover missing actors, bad inputs/applicability/examples, concurrent drafts, immutable content,
retry safety and transfer refusal. Desktop/compact-laptop and keyboard/profile/dirty-state checks are required.

## Implementation plan for #110

**5–8 h to shipped · owner time 20–30 min**, revised from preliminary 4–7 h after architecture inspection.
Uncalibrated for this feature; overhead follows #54. One child, one full gate and parent-owned independent review,
integration and deploy; no separate framework ticket or bundle overhead. The first preparation assignment ends
with these records, not code. Subsequent assignment names #110 and starts meaningful failing tests per slice.

| Slice | Planned paths (new files are proposals) | Purpose/check |
| --- | --- | --- |
| Fixed evaluator | `src/domain/calculators/configured-definition.ts`, `component-build-up-v1.ts`, `plc-customer-request.ts`; existing `types.ts`, `registry.ts` and focused tests | Strict bounded definition/input validation, example fixtures, exact Decimal outputs; preserve built-in dispatch/artifacts. |
| Persistence | `src/db/schema/planning.ts`, `drizzle/0019_configured_calculators.sql`, `drizzle/meta/*`; `src/application/integrity-audit-manifest.json` and relevant schema/backup/recovery verification | Nullable configured definition JSON and draft revision on existing global versions, plus append-only global calculator definition events; publication guard, constraints, grants and clean/upgrade migration evidence. |
| Lifecycle boundary | New `src/contracts/configured-calculators.ts`, `src/application/configured-calculator-service.ts`, command schemas/HTTP handler; `src/app/api/calculators/**/route.ts` | Global create/save/validate/publish with origin/actor checks, locks, CAS and idempotency; no project sequence bump. |
| Admission/application/replay | `src/application/legacy-definitions.ts`, `managed-calculation.ts`, `editing-queries.ts`, `editing-service.ts`, `calculator-catalogue-queries.ts`, `recalculation-parity.ts`; `src/contracts/editing.ts`, `calculator-catalogue.ts` | Add explicit configured dispatch/admission alongside maintained built-ins; preview/commit and exact historical replay share it. Preserve project write/allocation service boundaries. |
| Transfer limits | `src/application/project-export-mapping.ts`, `project-import-service.ts`, `project-refresh-service.ts`, related analysis/HTTP only as needed | Explicit rejection with unchanged-project proof; retain built-in-only formats rather than adding portability. |
| UI | `src/features/calculators/calculators-screen.tsx`, proposed `configured-calculator-editor.tsx`; `src/features/editing/estimate-editor.tsx`, proposed `configured-calculator-inputs.tsx`, `estimate-defaults.ts`; `src/features/scope/workspace-screen.tsx`, existing editor-session support as needed | Catalogue actions and bounded forms, explicit method switch/input defaults, correct dirty/profile/navigation guard; avoid legacy fallback for configured input. |
| Tests/docs | Focused domain/application/DB tests; `tests/e2e/configured-calculators.spec.ts` plus affected catalogue/session/estimate specs; on implementation, `docs/04_DOMAIN_MODEL.md`, `05_ESTIMATION_ENGINE.md`, `07_UI_UX_SPEC.md`, `09_PROJECT_PLAN.md` F-010, `14_REPOSITORY_ARCHITECTURE.md`, relevant help/user guide | Explain implemented contracts and limitations. If styles change, update `docs/DESIGN.md` and design-system records together. No later feature. |

Schema impact: **one planned additive migration**, no hard deletion, no estimate/baseline data rewrite and no
project-owned calculator tables. Existing built-ins keep a null configured definition/default draft revision;
new configured rows store the versioned strict definition. Events record UUIDv7 identity, model version,
request identity, operation, draft revision, actor/assurance/time and publication/draft evidence. Extend published
immutability to every new content field and append-only event guards; the events are audit evidence, not an
event-sourced authority. Preparation used provisional D-165 / ADR-087; calculator records were renumbered
at integration to **D-166 / ADR-088**, preserving diagnosis D-165 / ADR-087.

Integration sequencing correction (2026-11-13, parent instruction): the owner's #111 comment explicitly
queues diagnosis last, only when no other ready ticket is waiting. No diagnosis implementation PR, branch
or migration exists. Its unused 0019 reservation therefore must not block ready #110. Calculators retain
actual next migration **0019**, with the original coherent SQL, journal and snapshot from `de9db588`.
Diagnosis #111 takes the next available migration when implementation starts (currently **0020**), rechecked
then. The earlier pending 0020 scaffolding and artificial dependency are removed. This is routine sequencing
coordination, not a new product decision or authorization to implement diagnosis; its policy, scope and queue
priority remain unchanged. No placeholder or out-of-order migration is created. Existing publication
guards do not automatically protect new columns, so omission is a blocking integrity defect.

Run focused tests first, then `scripts/gate.sh --base db8cf5ea8d6cb920a6e0c9dd37626fb2f31d81e8` in this task's
isolated environment; calculation/schema/service changes select FULL by the existing map. Include clean migration,
upgrade, schema-integrity and recovery coverage. Full gate success alone is not independent review. Recheck input
parsing/actor/origin/concurrency boundaries by hand and in review. No migration rollback or older-image
compatibility claim is made in advance; deployments keep D-080 backup/clean-main/review/rollback boundaries.

## Alternatives excluded

Project-owned methods would duplicate shared assumptions; elevated authors require unapproved authentication.
Formula/code editing and generalized rules introduce a larger execution/validation surface than the owner needs.
NASA/COCOMO implementations, safety assessment, calculator comparison, automatic/bulk conversion, retirement/deletion
UI, portable configured-calculator transfer, pricing and scheduling/FTE changes remain outside this decision.

## Requirement and consistency check

| Parent story | Acceptance coverage | Ticket |
| --- | --- | --- |
| S1 author/validate | AC1–AC3 | #110 |
| S2 global publication | AC3–AC5 | #110 |
| S3 explicit work-package use | AC5–AC6 | #110 |
| S4 historical/legacy continuity | AC7–AC8 | #110 |
| UI, compatibility and verification | AC9–AC10 | #110 |

All stories have actors/benefits and checkable acceptance; all tickets trace to #76, with no cyclic dependency.
No owner product question remains open. Global authoring does not change project isolation, immutable revisions,
baseline membership or explicit-actor rules. This decision supplies the previously missing post-V0 authoring
authority; it does not make the earlier V0-only prohibition or generic formula-DSL exclusion disappear.

## Implementation UI contract — 2026-11-13 (#110)

Recorded before TSX changes under the owner's OpenAI/Fast override. Reuse catalogue cards, toolbar buttons,
Field/EditSection, native inputs/selects/checkboxes, EditorModal and existing error/notice styles and tokens.
No new palette, layout system or global shortcut.

- In Calculators, View retains inspect/refresh. Named Edit adds **Create calculator**, **Start PLC calculator**,
  **Edit draft** and **New version** as applicable. Published rows remain read-only and display publisher/time.
- Authoring uses an existing modal form: name/version, component rows (key, label, unit, reference hours,
  quantity bounds/default/integer), factor groups (key/label, explicit component checkboxes, option keys/labels/
  multipliers/default), contingency default, and worked examples. Examples use the same bounded input controls
  plus independently entered expected component/total/contingency values. No JSON/code/formula editing.
- Save draft, Validate and Publish are distinct actions. Publish validates the saved revision; unsaved changes
  must be saved first. Show draft revision, validation results and the provisional PLC assumption notice.
  Cancel/close and shell navigation use existing discard confirmation; profile change preserves dirty work
  read-only. Busy operations cannot silently duplicate or switch attribution.
- Configured estimate inputs render component enable/quantity, factor selects and contingency percent using
  normal fields; preview lists component person-hours and separate expected/contingency/commercial/quoted totals.
  Method switching remains explicit and resets only the proposed inputs/allocations, never saved history.
- Both 1440×900 and 1280×720 retain scrollable forms with reachable actions, visible labels, native keyboard
  operation, error focus/feedback and text publication states. Baselines/Plan stay read-only.

TDD seams agreed by #110: public pure evaluator/validation (spec examples and rejection), lifecycle/service/HTTP
with real isolated PostgreSQL (CAS/retries/immutability and actor/origin safeguards), and browser author → validate
→ publish → use in two projects → publish v2 → inspect/replay v1 + legacy. Tests observe these boundaries; no
private implementation mocks. Independent review belongs to the parent; this worker does not delegate.
