# ADR-070 — Built-in calculators provisioned on project creation

Status: Accepted 2026-11-04 under the owner-approved day-run task B1 (owner approval
~10:25 UTC). Decision: D-130. Extends the definition bootstrap of
[ADR-052](ADR-052-project-import-provenance-and-bootstrap.md) decision 6 to project creation.

## Context

The published built-in calculator definitions (model families/versions `legacy_psp` and
`direct_hours`, lookup sets `base-hours` and `planning-hours`) are global rows shared by every
project. Until now only imports (transfer import, refresh, Legacy workbook import) created them,
through the idempotent global bootstrap `createApprovedLegacyDefinitions`. On a fresh install a
newly created empty project therefore had no calculator to choose, and **Create estimate** was an
inert control (found by the 2026-11-04 manual validation pack, owner item 1). Live was unaffected
because earlier imports had provisioned the definitions.

## Decision

1. `ProjectService.createProject` calls `createApprovedLegacyDefinitions` with the creating actor
   before the project transaction, exactly as imports do. A replay of an already committed
   creation request does not call it.
2. The bootstrap stays a global definition write, not a project mutation: it runs in its own
   `READ COMMITTED` transaction under the existing advisory lock and its fixed 2-second lock
   timeout (independent of the project-creation lock timeout), ensures
   each artifact by key and version, and verifies the stored rows against the maintained
   registry artifacts (`requireManagedModel` / `requireManagedLookup`). The project transaction,
   sequence, `BOOTSTRAP` change set, audit event and receipt are unchanged.
3. A database that already holds the definitions (live, or any server after its first import)
   gains no rows; existing IDs and `published_by` are kept. On a fresh database the first
   creating actor is recorded as `published_by`.
4. A lock timeout during the bootstrap is answered like any other project-creation lock timeout
   (retryable "busy"). A stored definition that no longer matches the maintained artifact makes
   creation fail loudly with a plain message (HTTP 422, detail `BUILT_IN_CALCULATOR_MISMATCH`), as
   an import already refuses; nothing is coerced. The bootstrap commits
   on its own, so definitions it created stay in place if the project transaction then fails
   (for example a duplicate code); they are the same global rows any later creation or import
   would reuse.

## Alternatives considered

- **Seed in a migration:** would duplicate the registry artifacts in SQL (a second, unverified
  copy of published inputs) and needs a `published_by` user that does not exist at migrate time.
- **Separate install step or system user:** adds an operator step that can be forgotten and a new
  identity concept; rejected for V0.
- **Provision on reads (editor snapshot):** a GET must not write.

## Consequences

- No migration, schema, calculator, published-artifact or historical-result change; image
  rollback stays possible (definitions created by the new code remain valid for older code,
  which already reads and reuses them).
- Because definitions are global, an empty project created on a fresh server before this change
  becomes usable as soon as any new project is created or any import runs.
- Amends D-096's freeze for this defect fix only.
