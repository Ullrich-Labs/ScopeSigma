# Architecture deepening candidates (2026-11-09)

Status: **review only, nothing implemented, no task started.** Reviewed revision: `main` `3cbf851`.
Full report with before/after diagrams: architecture-review.html (MOVED.tsv: reports/delivery/2026-11-09/architecture-review.html, in Git history)
(open in a browser; loads Tailwind and Mermaid from CDNs).

The review looked for shallow modules that could become deep ones, weighted to the files
changed most in the five weeks before the review. Vocabulary (module, interface, seam,
depth, leverage, locality) follows the `codebase-design` skill; see [docs/agents/](../agents/).

## Candidates

| # | Candidate | Strength | Friction |
|---|---|---|---|
| 1 | One editing draft lifecycle | Strong | The stale-base-revision path is written three times (`phase-editor.tsx:90`, `scope-editor.tsx:66`, `estimate-editor.tsx:163`) plus a retirement variant; only Playwright reaches it. |
| 2 | Pure workspace session model | Strong | `workspace-screen.tsx` has 16 `useState` calls and copies the "enter Edit" sequence five times; `useWorkspaceEditorCoordination` takes 14 parameters, five of them raw state setters plus `updateView`. |
| 3 | Close the two write-protocol bypasses | Strong | `setProjectHidden` re-implements lock, replay and sequence handling and has drifted (hard-coded 2 s lock timeout, different payload comparison, no ACTIVE check). `createProject` and the import commit duplicate the project bootstrap. Must keep ADR-049's same-UPDATE rule. **Done (#234, #269):** `src/application/project-write-protocol.ts` (`runProjectWrite`, `runProjectBootstrap`); `write-protocol-bypass.test.ts` detects new bypasses. |
| 4 | Revision writers per entity kind | Worth exploring | Each revise/retire handler rewrites base check, revision insert, pointer update and audit. Estimate retirement exists twice (`project-service.ts:678`, `planning-service.ts:467`). |
| 5 | One HTTP request guard and error envelope | Worth exploring | Four adapters rename the baseline guard's error codes by string replacement; three origin guards differ; seven error mappers. |
| 6 | One vocabulary module | Worth exploring | The same field carries different labels in different places; six ad-hoc humanisers; `shared/plain-language.ts` imports its tables from the customer report module. |
| 7 | One bulk project-state writer | Speculative | Transfer import, refresh and legacy import each redo stamping, batching and estimate fan-out. Overlaps candidate 4. |

Already deep, leave alone: the project write protocol (`project-write-protocol.ts`), baseline creation,
`editor-session-state.ts`, the legacy workbook adapter, and the pure delta, transfer-analysis,
refresh-planning and workspace-derivation modules.

Line references were taken at `3cbf851`. Candidates 1, 2, 3 and 5 were spot-checked against the
code by the orchestrator; the others rest on the exploration agent's references and need
re-checking before work starts.

## Candidate 1: implementation estimate

Estimated 2026-11-09 from reading the code. It is a judgment, not a measurement, and the
interface is not designed yet (the skill's grilling step comes first).

### Scope

Behaviour-preserving refactor inside `src/features/editing/`. No schema, migration, route,
contract, calculation or visible-text change.

| Step | Work | Share |
|---|---|---|
| 0 | Design the interface (grilling, optionally design-it-twice). Decide what the estimate editor keeps. | 10% |
| 1 | Pure lifecycle module: opened base revision, draft, dirty, conflict row from the 409 payload, reload vs reapply, "entity is gone", load error. Node tests with snapshot fixtures. Pattern: `editor-session-state.ts`. | 25% |
| 2 | Thin hook around it, with `loadEditing` passed in. | 5% |
| 3 | Migrate the phase editor (simplest), then the scope editor. | 20% |
| 4 | Migrate the estimate editor. | 25% |
| 5 | Full M7 gate, dual review, fixes, deploy. | 15% |

### Size

- New: one pure module of roughly 150–250 lines and roughly 250–350 lines of node tests.
- Changed: three editors (about 63 KB of dense source together). Each loses its state set,
  conflict lookup and `rebase` function.
- Effort: about **3–4 developer days** human-equivalent. In the agent workflow: one
  implementation worker session, one full gate, both reviewers, and probably one or two
  repair cycles; plan **one working day end to end**, of which steps 1–3 are about half.

### What makes it harder than it looks

- **Estimate editor.** Its `rebase` also resets the calculation preview, turns off
  allocation-follow, tracks `openedDraft` separately, and rejects "another estimate now exists".
  Its conflict can come from the preview as well as the save. Expect the lifecycle interface
  to need a per-editor hook for "after rebase", or the estimate editor keeps a small part itself.
- **Retirement editor.** It works from a server preview and an acknowledgement, not from a
  draft. Recommendation: leave it out of the first slice, or share only the conflict detection.
  Estimate above excludes it.
- **Create mode.** The scope and phase editors open without a base revision; the "gone" rule
  differs per editor.
- **Messages.** Each editor has its own load-error wording. The text must stay identical.
- **Tests.** Vitest runs in node and includes only `*.test.ts`; hooks stay untested in node.
  Keep the hook thin and put the rules in the pure module.

### Acceptance checks

- Existing Playwright specs pass unchanged: `editing-estimate-conflict`, `d089-create-conflict`,
  `d089-phase-follow`, `editing`, `pane-estimate-editor`, `pane-phases-retirement`, `editor-session-guard`,
  `pane-item-editor`, `v0-editor-keys`.
- New node tests cover, per entity kind: conflict detected, reload takes current values,
  reapply keeps the user's changed fields, entity gone, load error, save state reset.
- No changed user-visible text; no change under `src/app/styles/`.
- Full M7 gate green. Review: both reviewers (stateful editor UI, AGENTS.md task workflow).
- Runtime change, so it deploys under the ship rule.

### Risk

Medium. The conflict path protects against silent overwrite (invariant: no silent overwrite or
data loss), and it is exercised mainly by a handful of end-to-end specs. Migrate one editor per
commit so a regression points at one editor.

### Start prompt

> Objective: candidate 1 of `docs/planning/ARCHITECTURE_DEEPENING_CANDIDATES.md` (one editing draft
> lifecycle). Project: the ScopeSigma checkout, branch `task/editing-draft-lifecycle` from current
> `main`. Read AGENTS.md, the handoff, that planning file and ADR-075 §4.7–4.9, ADR-010. First
> re-check the line references, then run `/mattpocock-skills:grilling` on the interface before any code.
> Constraints: behaviour-preserving, no visible-text change, retirement editor out of scope.
