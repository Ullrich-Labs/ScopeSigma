# ADR-061 — Legacy blank-type / unknown-size write guard and v2 publication compatibility

> Workbook-import operations and implementation requirements: **Superseded by ADR-089 (D-167)**, 2026-11-13. [Retirement decision](ADR-089-retire-legacy-workbook-import.md). Calculator behavior, historical evidence and stored-provenance compatibility remain in force.

Status: Accepted 2026-11-02. Decisions 1–4 (the guard) are owner-approved D-119 (day-plan
approval C, "C: yes", `reports/delivery/2026-11-02/day-plan.md`) and implement the backlog
guard tracked by D-073. Decision 5 is an orchestrator technical compatibility repair inside
day-plan task T3 ("v2 compatibility evidence"); it changes no product behaviour. Design checked by
two parallel independent reviews before coding, both PROCEED WITH CHANGES, changes applied
(record: `reports/delivery/2026-11-02/calculator-guard-and-v2-evidence.md`). Amends the
[ADR-050](ADR-050-project-export-and-import.md) round-trip statement for one case (decision 2).
M7 maintenance.

## Context

### The bypass (D-073, H-29)

Legacy PSP input has a work-package type and a `sizeOrDirectHours` text. In both published
implementations (`src/domain/calculators/versions/260722-v1/legacy-psp.ts`,
`.../260722-v2/legacy-psp.ts`), after each version's own input validation (v2 also checks
shape and decimal precision):

- a blank type resolves base hours to zero, including a numeric size (ADR-021; Excel
  `IF(type="",0,…)` parity);
- with a known type, a nonblank size that is neither a size key (`XS`–`XL` as recognised by
  `normalizeSize`) nor a non-negative number is rejected (`UNKNOWN_SIZE`);
- with a **blank type**, a nonblank size text that is neither a size key nor a number (for
  example `Q`) is never checked: base and planning hours are zero and the text has no effect.
  Other inputs (extras, risk, override, buffer) still apply. H-29 characterises it as
  0 / 0 / 0 / 0 with no other inputs.

This last case contradicts ADR-021 ("a nonblank unknown size remains an error") and invariant 23
(no silent acceptance of bad input). D-073 (2026-10-14) kept published v1/v2 behaviour unchanged
and tracked "a guard at import or editor level, or a future calculator version".

Reachability (base `328cf82`): estimate routes and services through `calculateMaintainedEstimate`
(`planning-service.ts` create, input revision and recalculation; `editing-service.ts` preview;
synthetic workspaces); the legacy workbook import Legacy work-package branch (`psp-adapter.ts`)
and its commit-time preview validation (`legacy-import-service.ts`); and transfer/refresh import
through `resolveTransferEstimate` (`domain/project-transfer/analyze.ts`). The editor shows a
stored blank or unknown type as its own option (`estimate-editor.tsx`), so an affected stored
estimate can be resubmitted unchanged.

Combinations that are **not** the bypass and stay valid:

- blank type + blank size: base and planning zero (ADR-021);
- blank type + known size key: base zero, planning from the size (H-10);
- blank type + numeric size: base zero, number ignored (ADR-021 formula parity; accepted
  historical round-trip case "Historical blank type override");
- known type + any valid size or number.

### v2 publication representation (handoff "Calculators" item)

Commit `76445e7` (2026-10-30 13:17 UTC, Zod 4.4.3 → 4.6.6) changed `z.toJSONSchema` output for
the nullable `sourceFormula` strings (`anyOf` → `type` array): `direct_hours.sourceFormula` and
`legacy_psp.selectedEffortOverride.sourceFormula`. `requireManagedModel` compares published
`input_schema_json` exactly, so the live database (published before that commit) was rejected.
Commit `4e1a50c` (15:02 UTC) made the registry load the original publication schemas from the
committed artifact `260722-v2/published-input-schemas.json`; since then every new database
publishes the original representation regardless of the Zod version. A database that first
published v2 while the code was at `76445e7` through `0cac587` inclusive would hold the newer
representation. Today such a database fails definition setup (imports, practice project), every
calculation write, and shows its estimates as not editable (fail-closed; no wrong result). On
2026-11-02 no Docker volume created in that window exists on the host.

## Decision

### 1. Guard rule (pure domain)

A Legacy PSP input is **blocked for a new calculation** when, after trimming as the calculator
does, the work-package type is blank **and** the size text is nonblank **and** it is neither
recognised by `normalizeSize` nor a non-negative number by the calculator's own `NON_NEGATIVE`
pattern. Code `BLANK_TYPE_UNKNOWN_SIZE`; field `sizeOrDirectHours`. Non-string values are left to
the calculator's own validation (`INVALID_INPUT`). The rule is one pure function outside the
published version folders (for example `src/domain/calculators/legacy-input-guard.ts`), shared by
every write path and the read-time notice.

### 2. Where it applies — new calculations only

- **Estimate writes:** every service path that creates a new Legacy calculation from submitted
  input (create, input revision, recalculation on other estimate edits) and the editor preview.
  A committed request retried with the same request id still returns its stored receipt: the
  guard must not turn an idempotent replay into a rejection. Rejection is a field error
  (HTTP 422) and writes nothing.
- **Workbook import:** the Legacy work-package branch of the analysis raises an ERROR on the
  row; the commit-time preview validation repeats the check as a backstop (after receipt
  handling). Group-row recompute and direct rows are unchanged; direct rows ignore their
  Legacy input columns and stay out of scope.
- **Transfer and refresh import:** `resolveTransferEstimate`, which runs for every estimate of
  a new project and only for refresh estimates that are written. Rejection is E10 (calculator
  rejection), nothing written. Unchanged carry-over, LOCAL conflict choices and retirement are
  not checked. Amendment to ADR-050 "Round trip": a project containing a stored affected
  estimate cannot be imported as a new project until that estimate is corrected; the export
  itself is unchanged.

Not checked: replay, reads, `calculateVersionedModel`, `m3-evidence`, baselines, comparisons,
exports, retirement and other lifecycle-only changes. Published v1 and v2 implementations,
outputs, warnings, traces and stored definitions do not change. No new calculator version, no
migration, no stored-data rewrite.

### 3. Existing records

Stored affected estimates stay readable, exportable and comparable, and replay exactly as their
published version already does (existing v1 precision limitations unchanged). They surface a
derived, read-only notice computed from the stored inputs (never written back) in the item drawer
and the estimate editor: "Size “Q” is not a size and has no effect because no work package type
is set (0 base and planning hours). To save changes, choose a type and a size, or clear the size;
clearing it keeps the totals the same." Saving any change requires one of those corrections;
retiring the estimate does not. Baseline creation is not blocked.

### 4. Message and help

Plain language, no codes in the visible text, shown on the size field:
"“Q” is not a size. Without a work package type it counts as 0 base and planning hours. Choose a
type and a size (XS–XL or hours), or clear the size." The editor mirrors the rule client-side;
the server is authoritative. Field help for type and size states the rule.
`docs/help/CALCULATOR_AND_ALLOCATION_HELP.md` (H-29 stays as calculator characterisation; the
"Unknown-size bypass" note says new writes are guarded by D-119) and
`docs/05_ESTIMATION_ENGINE.md` are updated.

### 5. v2 publication compatibility (technical repair)

`requireManagedModel` accepts a v2 `input_schema_json` equal to that family's original artifact
**or** that family's one fixed alternate, committed as a new artifact holding the exact output of
`z.toJSONSchema(…, { io: "input" })` at `76445e7` with that revision's lockfile (Zod 4.6.6). A
family never accepts the other family's alternate. Version, implementation reference, component
and rounding manifests stay exactly compared; new publications write only the original; stored
publications are never rewritten; the database immutability trigger is unchanged. Evidence:
regeneration command and sha256 of the alternate, a test that it differs from the original only at
that family's `sourceFormula` node, tests rejecting a third variant and a cross-family alternate,
a test that a fresh publication stores the original exactly, and a test that a database published
with the alternate can create calculations whose stored values match the original-published case.

## Alternatives considered

1. **New calculator version `260722-v3` with strict rejection.** Rejected: duplicates the
   published model for a validation-only change; every existing v2 estimate would become
   uneditable against the new current version (`requireManagedModel`) and raise W3 in
   transfer/refresh. Remains available if a later formula decision needs a new version anyway.
2. **Changing v2 to reject.** Rejected: rewrites published behaviour (invariant 16, D-073).
3. **Also blocking blank type with a numeric size, or every blank type.** Rejected: ADR-021
   formula parity and accepted historical cases; outside D-073 and approval C.
4. **Silently clearing the size or substituting a default type.** Rejected: silent coercion
   (invariant 23) and a hidden calculation path.
5. **Blocking baselines that contain stored affected records.** Rejected: changes baseline
   validation for historical data without a new write.
6. **v2 compatibility by semantic JSON Schema normalisation.** Rejected: widens acceptance; an
   exact alternate accepts only the one representation that could have been published.
7. **v2 compatibility by documentation only.** Rejected: such a database could not save any
   estimate; the repair is small and exact.

## Consequences

- New writes can no longer create a Legacy calculation whose unknown size text is silently
  ignored. Workbook rows, transfer files and API calls with that input are rejected clearly.
- Historical results, published definitions and replay are unchanged.
- The handoff "Calculators" limitations close once shipped.
