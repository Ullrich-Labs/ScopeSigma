# ADR-050 — Project export and import in one transfer format

Status: Accepted 2026-10-31 for owner-approved D-104. M7 maintenance. The orchestrator
(claude-opus-5-5) designed it from the AI intake format 1.0 (`docs/templates/ai-project-intake/`).
Two parallel design reviews checked it: claude-opus-5-5 at xhigh and gpt-6-astra at high
(Fast). Both returned PROCEED WITH CHANGES, and the changes are applied here. They are: one
GROUP root, contract limits that match stored data, the rule table below, the recalculation
allocation policy, round-trip scope, and the sequence and receipt rules. The implementation
tasks review their own designs and code ([plan](../archive/planning/PROJECT_TRANSFER_PLAN.md)). Amended 2026-11-05 by D-137 / [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md) (see the amendment at the end).

## Context

The owner wants to prepare projects with AI models and load them automatically. They asked
on 2026-10-31: "It should match the same export format that a project can be exported in.
Only then does this make sense. I want a project export and import function." ScopeDelta
currently has only the deterministic legacy-workbook adapter (D-029). It cannot export a
project or load a native file. D-096 freezes features until pilot start. The owner request
amends the freeze for this feature only, as D-098 and D-099 did.

## Decision

1. **One format.** `scopedelta.project-transfer` version `1.1` is used for export, import
   and AI drafts. The authoritative contract is the Zod schema in
   `src/contracts/project-transfer.ts`. The JSON Schema in `docs/templates/ai-project-intake/` is
   generated from it, and a test keeps the two equal. Refinements that JSON Schema cannot
   express are listed in the spec as import-time checks. Import also reads intake `1.0`
   drafts, which have the same shape.
2. **The contract mirrors the application, not the authoring guide.** Anything the
   application holds in a project's working state must survive export. That covers:
   - any project code;
   - text with the API's limits, which are often none, and no character rules (legacy
     cells can contain line breaks);
   - calculator inputs at their stored precision (260722-v1 accepted any precision);
   - empty lists: no scope, dimensions without values, and no allocation rows when the
     expected effort is 0;
   - allocations to parent phases, duplicate outline codes, blank legacy types, effort
     overrides and direct-formula provenance.

   `scope` is **one optional root GROUP**, because the application allows at most one
   active root and requires it to be a GROUP (`validate-hierarchy.ts`, check
   `scope_item_revisions_root_is_group`). The AI spec's stricter guidance becomes import
   **warnings** that the user acknowledges (rule table below), never schema errors.
3. **Export is the current working state of one project:** its vocabulary, phases, the
   active scope tree in display order, the current estimates and their inputs, `HOURS`
   allocations, calculated totals and calculator version, and resource assignments
   (FTE × 100 as an exact percent). It is read from one coherent snapshot. It excludes
   retired items, history, change sets, audit events, receipts, baselines, users and the
   hidden flag. Refs are derived deterministically from stable ids. They are file-local and
   never stored as identity (invariant 3). Export is read-only and allowed in View mode.
4. **Import always creates a new project.** It never merges into or updates an existing
   project. Analysis, preview and commit stay separate (AGENTS.md):
   - *Preview* writes nothing. It parses the file and applies the cross-reference and
     arithmetic rules (the rule table below). It runs every calculator, converts `PERCENT` rows to
     hours with the largest-remainder rule (spec 7.3), and compares the results with the
     file's `calculated` totals. It returns counts, phase totals, errors, warnings,
     `reviewNotes`, rationales and the SHA-256 of the file.
   - *Commit* repeats the whole analysis on the same bytes and requires:
     - the matching SHA-256;
     - the acknowledged warning ids;
     - a change-set reason, taken from the file or entered by the user;
     - a commit `requestId`, so a replay returns the same result (write protocol step 3).

     It then creates everything in **one transaction**, so it never leaves a partial
     project. The transaction creates the project row and imports the content at one
     project sequence, with UUIDv7 ids, the import change set, audit events and one
     receipt. A duplicate-code race returns 409. The import task records in ADR-052 how
     this relates to the existing bootstrap. Today `createProject` writes a BOOTSTRAP change
     set at sequence 1, a PROJECT_CREATED event and a CREATE_PROJECT receipt; the UI must
     not mislabel an imported project.
5. **No silent changes to calculations.** Import creates estimates only with the current
   published calculator version. An estimate is a blocking difference, listed per item,
   unless the user explicitly accepts recalculation in the preview (W3), when:
   - the file names another calculator version, or
   - the recalculated totals differ from the file's `calculated` totals.

   If the recalculated expected effort no longer matches the file's `HOURS` rows, accepting
   W3 also accepts redistribution. The rows are used as weights and rescaled with the
   largest-remainder rule (spec 7.3), and the preview shows old and new hours per phase.
   If the old rows total 0 while the new effort is above 0, the estimate is an error (E8).
   Inputs that the current calculator rejects, such as more than 6 decimal places from
   260722-v1, are errors (E10) that the user fixes in the file. The source project's
   historical results are never touched (invariant 16).
6. **Attribution and access.** Import needs Edit mode and an explicit D-097 actor. Export
   needs only a read. The provenance of an import change set (a new source type with a
   migration, or the existing type with a `project-transfer:sha256:<hash>` reference) is
   decided by the import task in its own ADR.
7. **Out of scope:** importing into an existing project, exporting baselines or history,
   CSV/Excel/Microsoft Project transfer, preserving identity across instances, and
   percentage allocation as stored V0 behaviour. `PERCENT` exists only in files and is
   converted once at load.

## Import rule table

Errors block the import. Warnings need explicit acknowledgement by their stable id
`W<n>:<ref or key>`. The AI spec's V-numbers map to these rules; Task 1 updates the spec.

| Id | Rule |
|---|---|
| E1 | The file parses with the contract (format 1.1, or 1.0 relabelled). |
| E2 | The project code is unused, compared the way project creation compares codes (`normalizeControlledName`). |
| E3 | Refs are unique among phases and among scope items. |
| E4 | Every reference resolves **exactly**: resource-type key, tag category + name, dimension key, value key within its dimension, phase ref. |
| E5 | The database's unique constraints hold: resource-type key, tag category + stored normalised name, dimension key, value key within its dimension. The task verifies the exact semantics in `src/db/schema`. |
| E6 | On any item, a single-value dimension has at most one value and no tag or value repeats. On a work package, no resource type + phase pair repeats. |
| E7 | Structure: one GROUP root (the contract), groups own no estimate or resources, and work packages have no children. |
| E8 | Allocation: each phase at most once. `PERCENT` rows add up to exactly 100. `HOURS` rows add up exactly to the **recalculated expected effort** of either model, unless W3 redistribution is accepted. Rows may be empty only when that effort is 0. |
| E9 | The commercial-mode and buffer-rate pairing holds (the contract), and so does the phase external source/id pairing. |
| E10 | The current calculator accepts the inputs and returns a numeric expected effort. Legacy FIXED with zero likely effort fails here. |
| E11 | Dates are real, and no finish date precedes its start date. |
| E12 | A resource percent is above 0 and has a phase (the contract). |
| E13 | The file is within the import size limit set by the import task. |
| W1 | Vocabulary keys, names or labels collide only after normalisation (NFKC, trimming, collapsed whitespace, case). Legal in the database, confusing to users. |
| W2 | An allocation or resource uses a parent phase. |
| W3 | An estimate is recalculated: another calculator version, or totals that differ from `calculated`. Accepting it includes any redistribution. |
| W4 | Duplicate outline codes. |
| W5 | Work packages without an estimate (the project cannot be baselined until they have one). |
| W6 | The file uses intake format 1.0. |

## Round trip

**2026-11-02 amendment — [ADR-061 decision 2](ADR-061-legacy-blank-type-unknown-size-guard.md#2-where-it-applies--new-calculations-only):**
a project holding a stored Legacy estimate with blank type and unknown size text
can still be exported, but cannot be imported as a new project until that estimate
is corrected. Unchanged refresh carry-over remains allowed.

Export, import as a new code, and export again. The two documents must be equal apart from
refs, `source`, the project code and name. This applies whenever every estimate already uses
the current calculator version and no W3 was raised. Projects with 260722-v1 estimates differ
only where W3 was accepted: `calculatorVersion`, inputs normalised by the current calculator,
recalculated totals and redistributed allocations. Tests list these differences per item.
The imported project passes baseline preflight whenever the source does.

## Consequences

- A project can move between instances, or be copied under a new code, without history.
  Loading the same file twice gives two independent projects.
- AI-drafted and exported files go through the same preview, so users see every warning and
  recalculation before anything is created.
- Legacy `260722-v1` estimates in an exported project can only be imported by accepting
  recalculation under the current version.
- A single transaction bounds the import size. The import task sets and tests a limit (the
  legacy import is proven at 3,000 mixed items, ADR-029).

## Amendment 2026-11-05 — D-137 / ADR-075

Launchers only: project **Export** moves to the toolbar **Export ▾** menu as "Project file (.json)" (View and Edit); **New project** and **Import project** move to the project switcher's Edit-only project actions. The import dialog, its readiness rules and the transfer format are unchanged. See [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md); the text above is kept as the historical record.
