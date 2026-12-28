# Project export and import — implementation plan (D-104 / ADR-050)

Owner request, 2026-10-31: a project export and import function in one format, so that
AI-drafted projects and exported projects load the same way. Read
[ADR-050](../../adr/ADR-050-project-export-and-import.md) first, then
`src/contracts/project-transfer.ts` and `templates/ai-project-intake/`.

## Base and branches

| Item | Value |
|---|---|
| Base | `task/project-transfer-contract` on origin. It contains this plan, ADR-050, D-104 and the contract. The contract was type-checked and smoke-tested outside the repository gate, so each task's gate is its first full verification. |
| Task 1: export | branch `task/project-export`, its own worktree and isolated Compose project |
| Task 2: import | branch `task/project-import`, its own worktree and isolated Compose project |
| Reserved records | Export: D-105 / ADR-051 (unused; see the register's [numbering note](../../02_DECISION_REGISTER.md#numbering)). Import: D-106 / ADR-052. Use them only if needed. Re-check `origin/main` before committing records. |

Both tasks run in parallel. Each is one Claude thread (claude-opus-5-5, high effort, fast
mode) acting as orchestrator, with **one** implementation worker:
`codex exec -m gpt-6.1-sol -c model_reasoning_effort='"xhigh"' -c service_tier='"priority"' -s danger-full-access -C <worktree>`.
That makes two OpenAI workers in total. Verify the model, effort and `"service_tier":"priority"`
in the worker's session log under `~/.codex/sessions`. Follow the owner's global rules for
briefs, dual parallel review, the gate, shipping and the handoff.

## Shared-file rules

- **Contract** (`src/contracts/project-transfer.ts`): either task may change it, only in a
  separate commit titled `contract: …`, and must tell the other thread at once
  (`t3_thread_send`) what changed and why. The second task to ship rebases and reconciles.
- **Only Task 2 adds migrations.**
- **The second to ship resolves conflicts** in `docs/DEVELOPMENT_HANDOFF.md`, the decision
  register, `src/features/help/field-help.ts` and the header/project components. Rerun the
  full gate after every rebase.
- **Ship order:** Task 1 ships first. Task 2 ships only after rebasing onto `main` with
  Task 1 included and passing the round-trip acceptance test. Deploys never overlap:
  before deploying, fetch and confirm that `main` fast-forwards to your head.

## Task 1 — export

Scope:
1. **Export service** (`src/application/project-export-service.ts`). It reads one project's
   current working state from one coherent snapshot (reuse the ADR-036 snapshot reads) and
   maps it to `ProjectTransferDocument`:
   - Include active items only: the single root group's scope tree and the phase tree, in
     sort order. Omit `scope` for a project without scope.
   - Copy text and input values verbatim, without trimming or rounding. A stored value the
     contract cannot represent is an export error. Warn when the project exceeds the import
     size limit.
   - Refs are deterministic: `p-<uuid>` for phases and `s-<uuid>` for scope items.
   - Vocabulary in its stored order.
   - Estimates carry `model`, `calculatorVersion`, inputs (empty optional inputs omitted),
     `HOURS` allocations and `calculated` totals.
   - Resources carry the percent as FTE × 100, exact.
   - `source` = `{ kind: "EXPORT", application, applicationRevision, exportedAt,
     projectCode, changeSequence }`. `changeSet` is omitted.
   - Every output passes `projectTransferDocumentSchema`.
2. **Route** `GET /api/projects/[projectId]/export`: read-only, View mode allowed, returns a
   JSON download named `<code>-seq<sequence>.scopedelta.json`. Hidden projects can be
   exported.
3. **UI:** an Export action in the project title actions, keyboard reachable, with field
   help. It must fit at the 1280×720 compact layout.
4. **Format documents:**
   - Add a script plus test that generates the JSON Schema from the contract
     (`z.toJSONSchema`) and fails when it is stale. List the checks it cannot express.
   - Update the AI spec, README and example to format `scopedelta.project-transfer` 1.1, and
     map the spec's V-rules to the ADR-050 rule table. AI drafts still include `changeSet`
     and use `PERCENT` for legacy estimates.
   - The README must distinguish a user's in-app import from an agent loading live data.
   - Keep the 1.0 example as a fixture named `example-project-intake-1.0.json`. Task 2 tests
     that path and must not depend on the new docs.

Acceptance:
- Unit tests for the mapping.
- Integration tests that export the synthetic workspaces and the legacy-import fixtures.
  They must include:
  - legacy v1 and v2 estimates, an effort override and direct-formula provenance;
  - multi-value dimensions, a dimension without values, and multi-line legacy text;
  - a qualitative and a quantitative resource;
  - parent-phase allocations and a zero-effort estimate without rows;
  - a project without scope.

  Every exported document passes the contract.
- Deterministic output for the same project sequence, apart from `exportedAt`.
- An e2e test downloads a file.
- Full gate passes: `VERIFICATION_MILESTONE=m7 docker compose --profile tools run --rm --build quality`.

## Task 2 — import

Scope:
1. **Pure domain module** (`src/domain/project-transfer/`), with no database or clock:
   - ref resolution;
   - the ADR-050 rule table: errors E1–E13 and warnings W1–W6 with stable ids;
   - `PERCENT` conversion and W3 redistribution by largest remainder;
   - comparison of recalculated and `calculated` totals;
   - a test that `transferReasonCodes` equals `changeReasonCodes` minus `LEGACY_IMPORT`.
2. **Import service** with separate analysis, preview and commit:
   - *Preview* writes nothing and returns counts, hours per phase, errors, warnings,
     calculation differences, `reviewNotes`, rationales and the file's SHA-256.
   - *Commit* re-runs the analysis on the same bytes and requires the SHA-256, the
     acknowledged warning ids, a change-set reason and a commit `requestId` for replay. It
     then creates the project and everything in **one transaction** under the write
     protocol (UUIDv7 ids, the import change set, audit events, receipt). A duplicate-code
     race returns 409. Record the bootstrap relation in ADR-052 (ADR-050 decision 4).
   - Any failure rolls back completely. Reuse the batch patterns of the legacy import
     (ADR-029/036) and the existing estimate validation.
   - Insert vocabulary the way single-definition writes do, not through the setup screen's
     character rules, so that legacy multi-line values round-trip.
   - Decide the change-set provenance (ADR-052; migration 0014 only if it is justified).
3. **Routes:** `POST /api/projects/import/preview` and `POST /api/projects/import/commit`,
   both requiring a D-097 actor. Set and enforce a size limit; prove it at 3,000 items or more.
4. **UI:** "Import project" next to project creation. It needs Edit mode and a named
   profile. The flow is: choose the file, see the preview (errors block; warnings and
   recalculations need ticking), enter or confirm the project code, name and change-set
   reason, then commit and open the new project. Field help applies. It must fit at
   1280×720.

Acceptance:
- Unit tests for every rule and warning, and for both conversions. Neither ever produces a
  negative row, and their rows add up exactly.
- Integration tests:
  - the 1.0 example (`templates/ai-project-intake/example-project-intake.json`, or
    `example-project-intake-1.0.json` after Task 1) loads;
  - a duplicate code is rejected;
  - a mid-commit failure leaves no rows behind;
  - the SHA-256 is checked and replay works;
  - an estimate needing recalculation is blocked until W3 is accepted, then redistributed
    exactly;
  - performance holds at the size limit.
- **Round trip** as defined in ADR-050, after rebasing onto Task 1. It covers a
  current-version project (equal documents) and a project with v1 estimates (only the
  listed W3 differences).
- e2e coverage of the import flow, and the full gate passes.

## Done

Both tasks are shipped and deployed with deployment records, both isolated Compose projects
are destroyed, and the handoff is updated. The owner can then export any project, give the
AI spec to a model, and import its file or an export as a new project.
