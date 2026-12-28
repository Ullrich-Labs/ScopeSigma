# ADR-046 — Project setup screen and additive vocabulary batch

Status: Accepted 2026-10-31 for owner-approved D-098. Design checked by two parallel
independent reviews (claude-opus-5-5 xhigh; gpt-6-astra high): both PROCEED WITH
CHANGES, changes applied. M7 maintenance.

D-100 / [ADR-048](ADR-048-persistent-edit-mode.md) supersedes the historical
single-save-then-View behavior mentioned below. Setup saves now keep Edit active.

D-113 / [ADR-059](ADR-059-vocabulary-rename-and-retire.md) supersedes decision 3
and the historical add-only UI wording: tags, dimension values and resource types
now support revisioned rename and terminal retirement.

Ticket #931 adds name-only creation of a tag or resource type from the work package
editor. It uses the same additive mutation and validation. The single-choice variant
returns the created stable ID in the receipt so the editor can select it without
replacing the draft or changing its base revision. Inline tags use the Project Setup
default category FEATURE. Inline resource types receive a generated technical key.

## Context

A pilot project could only be created with `scripts/project-create.ts`, and no UI, API
or CLI command created its tags, dimensions or resource types (full review F-1). The
owner approved a minimal setup screen (D-098). The service layer already creates each
vocabulary entry under the project write protocol. Vocabulary definitions are immutable,
unrevisioned rows. V0 scope says "single-item edits" (00_AUTHORITY) and the UI spec says
"V0 editing is single-item" with single-save-then-View; keeping Edit mode between saves is
D-090 multi-edit, deferred by D-096.

## Decision

1. **Project creation over HTTP.** `POST /api/projects` runs the unchanged ADR-019
   bootstrap transaction with an explicit D-097 actor and the same-origin JSON checks of
   other writes. The only addition is a pre-check that rejects a code equal to an existing
   one after NFKC, trimming, whitespace collapsing and lower-casing (409
   `PROJECT_CODE_EXISTS`); a colliding code from the same request id is handed to the
   bootstrap replay check. The CLI and the database still compare codes exactly.
2. **Additive vocabulary batch.** One editing command, `projectSetup.add`, adds new tags,
   dimensions, dimension values and resource types in one project mutation: one Change
   Set, one sequence, one receipt and one audit event per created entity. This is a
   narrow exception to "single-item edits": it creates new definition rows only, revises
   nothing, and has no base revision. Scope items, estimates and phases stay single-item.
3. **Add-only.** Vocabulary entries cannot be renamed or retired in V0. A mistaken entry
   stays selectable but unused; a replacement can be added under a different key and name.
   Rename or retirement requires revisioned definitions and a separate decision.
4. **No silent coercion.** Duplicates within the batch or against existing entries are
   rejected with row-level 422 issues. Values of a new dimension reference it by its
   position in the same batch, and values of an existing dimension by its id, so no key
   matching is guessed.

## Consequences

- No migration, trigger, grant or calculation change. The database unique constraints
  remain the backstop.
- Setting up a project needs one save per batch, compatible with single-save-then-View.
- Typos in project code/name and in vocabulary are permanent; the UI says so before saving.
- F-2 (importer validation on the real workbook) and F-15 (the Machine dimension is
  recognised by key `machine`) remain open.
