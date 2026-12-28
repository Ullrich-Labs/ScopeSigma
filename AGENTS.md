# AGENTS.md — ScopeSigma V0 Agent Rules

These rules are authoritative for every implementation, review and orchestration
thread, whichever agent or model runs it.

## Current delivery workflow

Follow D-070 / ADR-037: work directly from Git and read
`docs/DEVELOPMENT_HANDOFF.md` before continuation. Paperclip is retired; its role
assignments, invocation caps and dispatch procedures are historical only.
Complete routine approved steps independently and ask only for a genuine missing
decision, with a recommended solution. Use focused independent review for meaningful
changes and preserve concrete findings, tests and remaining limitations. Product,
release, deployment and permission gates below still apply.

## Spec gate

D-146 / [ADR-080](docs/adr/ADR-080-spec-gate-estimates-and-skill-routing.md). Binds every
thread and every agent, including requests typed by the owner.

- **Gate:** before the first edit that changes behaviour (code, schema, migrations, UI,
  configuration, scripts), name the **ticket** it serves: a GitHub issue labelled
  `ready-for-agent` with acceptance criteria and an estimate. A chat instruction is input
  to a ticket; the ticket is what authorizes the edit. A delegated brief names its ticket.
- **No ticket:** hold the edit. Say that the spec gate applies, then open the matching
  path in the same reply (mini-ticket, interview or bug diagnosis) as described in
  [spec-driven-workflow.md](docs/agents/spec-driven-workflow.md). A request to skip the gate
  gets the mini-ticket, which is the fastest path; the gate itself changes only through a
  new decision-register entry.
- **Estimate:** every ticket states hours to shipped as a range plus owner time. Show it
  unasked when proposing the ticket and again in the first line when starting work.
- **Exempt:** read-only questions and investigation; handoff, delivery and review records;
  review fixes that stay inside the current ticket's acceptance criteria; running recorded
  deploy, rollback and operations procedures (changing their scripts or configuration
  needs a ticket); throwaway prototypes on a `prototype/<name>` branch that merge nowhere;
  changes to agent rules and decisions, which take the decision-register and ADR route; the
  decision entry is their spec.
- **Read [spec-driven-workflow.md](docs/agents/spec-driven-workflow.md)** when opening a
  ticket, writing a spec or tickets, estimating, starting `/implement`, or choosing a skill.

## Task workflow

D-084 / [ADR-041](docs/adr/ADR-041-task-branches-isolated-worktrees-and-role-routing.md)
adds these ScopeSigma rules. Generic task preparation, model routing, sessions, review
and handoff contents are the owner's global agent rules; do not restate them here.

- **Branch:** `task/<slug>` from a recorded base revision. `codex/...` branches are
  historical records; do not rename, rebase or reuse them.
- **Environment:** one linked worktree outside the served checkout and one Compose
  project per task, created with `scripts/isolated-dev-env.sh` as described in
  [ISOLATED_DEVELOPMENT_ENVIRONMENT.md](docs/operations/ISOLATED_DEVELOPMENT_ENVIRONMENT.md).
  A gate sharded under D-140 / [ADR-077](docs/adr/ADR-077-streamlined-v0-acceptance-and-multi-server-verification.md)
  may use one isolated Compose project per shard, on any linked server, synthetic data only.
  Never use the live project, port 3000 or live images, and never develop in the served
  checkout.
- **Gates (D-202 / [ADR-106](docs/adr/ADR-106-per-change-gate-and-nightly-net.md)):** run
  `scripts/gate.sh --base <recorded base>` in the task worktree. It computes the tier from
  the changed paths and `config/gate/gate-map.json`, prints the reasons and uses the task's
  `quality` container: `none` for records and rules, `change` for ordinary changes, `full`
  for gate machinery, other full-class paths, unmapped paths or an empty diff.
  Use `--full` for complete checks, including releases, release candidates and nightly.
  Change passes are bound to their base. Served deploys and forced-full merge checks require
  `full PASS (complete)` on the exact revision.
  For the standalone Docker command and evidence paths, see [Gate tier](docs/agents/spec-driven-workflow.md#gate-tier).
  While a `gate-red` issue is open, deploy only its fix or a rollback.
- **Model routing (D-138 / [ADR-076](docs/adr/ADR-076-balanced-agent-routing-and-review.md)):**
  follow the owner's 2026-11-06 global mapping in `~/.claude/CLAUDE.md` (also loaded
  by `~/.codex/AGENTS.md`). It supersedes earlier Fast/xhigh and unconditional
  dual-review defaults. Use explicit runtime settings and record effective values.
- **UI design ownership (D-136, amended by D-138):** Opus leads UI design, planning,
  colours/themes, layout and visual review. Sol may implement an Opus-approved design
  only where the brief constrains design choices; Opus reviews visual fidelity.
  Use risk-tiered independent review: one Opus reviewer for small visual slices,
  one Astra reviewer for small logic/docs/tooling slices; both for stateful/complex
  UI (editors, guard/session, pane host, filter domain, shell behaviour, data flows),
  transaction logic, migrations, imports, calculation/data-integrity/security changes
  and every release integration/cross-slice review. Reviewers start fresh sessions;
  dual reviewers inspect the same revisions without seeing each other's findings.
  Checklist: [ui-review-checklist.md](docs/agents/ui-review-checklist.md).
- **Design system:** UI work follows [DESIGN.md](docs/DESIGN.md) and `docs/design-system/`
  (tokens, component guidelines, icons). They are derived from the code; the code,
  `docs/07_UI_UX_SPEC.md` and ADR-075 win on conflict. A change to `src/app/styles/`
  updates them in the same task.
- **Review evidence (D-070 / ADR-037):** record the reviewed base and head revisions,
  the reviewer's role and effective model, findings, applied fixes and re-verification
  in the task's handoff entry or a new dated section of the monthly delivery log (D-157); findings posted
  on the PR may be linked instead of repeated (D-147).
- **Handoff:** update [DEVELOPMENT_HANDOFF.md](docs/DEVELOPMENT_HANDOFF.md) before ending
  or handing over a task, including any isolated Compose project left running.
- **Ship completed tasks (D-093 /
  [ADR-043](docs/adr/ADR-043-standing-approval-for-task-completion-and-environment-cleanup.md)):**
  once the required gate (the tier `scripts/gate.sh` computed) passes and review has no
  open blocker, the change reaches `main` through its pull request: a separate review
  agent merges it by fast-forward (next bullet); where the change affects the runtime, the orchestrator then deploys from
  clean `main` without asking. Then, from clean `main`, run `scripts/dev/task-cleanup.sh <branch> --remote`
  (D-156): it archives the worktree's ignored evidence to `~/scopesigma-evidence/<branch>/`, runs
  `scripts/isolated-dev-env.sh destroy`, removes the worktree and deletes the local and remote branch.
  Prune unused Docker build cache and remove release images no longer in use (D-118,
  [release-image retention](docs/11_OPERATIONS_BACKUP_AND_SECURITY.md#release-image-retention-d-118)).
- **Pull requests and bundles (D-147 /
  [ADR-081](docs/adr/ADR-081-pull-requests-review-agent-merge-and-bundles.md)):** every
  change, docs-only and rules-only included, reaches `main` through a PR; never update
  `main` outside that procedure. Reviewers post findings on the PR. A fresh review agent, neither the
  worker nor the orchestrator, runs `code-review` with the ticket(s) as spec (the decision
  entry for a rule change) and alone pushes the verified fast-forward of the reviewed head,
  only when the merge conditions of ADR-081 hold; no squash or rebase merges. A passed gate carries
  over to a later head of the same PR that differs from it only in records paths (D-163). An owner-agreed
  bundle uses one complete gate (`--full`), PR and merge on its final head. Follow the
  [bundle workflow](docs/agents/spec-driven-workflow.md#bundles) and the
  [served deploy procedure](docs/11_OPERATIONS_BACKUP_AND_SECURITY.md#recorded-deploy-scripts-201)
  for the revision being deployed.
- **Rework prevention (D-173 / [ADR-093](docs/adr/ADR-093-rework-prevention-rules.md)):**
  operating policy (routing, review tiers, limits, retention, gate tuning, record formats) is
  replaced in place in `docs/agents/operating-policy.md`, with only a one-line register pointer and no ADR; merge review
  confirms new D-, ADR- and migration numbers are free on `main`; the handoff holds current state
  only; no literals for brand, account handle, host names or private paths; project mutations and
  baselines use only their protocol entry points; platform and tooling moves start on a
  `prototype/<name>` branch or trial; ship a thin version used on real data before hardening it.
- **Live boundary:** pilot start, V0 release, off-device storage, new external
  services, live-data changes outside a deploy and destructive database actions each
  need explicit owner approval. Deploy only from a clean recorded revision under D-080 /
  [ADR-039](docs/adr/ADR-039-dell-linux-release-and-production-runtime.md), never from a
  task worktree.

## First action in a new thread

1. Read this file, `docs/00_AUTHORITY_AND_V0_SCOPE.md`, and every document named by the active prompt.
2. Inspect the repository before modifying it.
3. State the active milestone, planned files, migration impact, and acceptance checks.
4. Do not implement a later prompt or deferred feature.
5. Stop at explicit user-approval gates.
6. Record any material departure from an accepted decision in the decision register and an ADR before coding it.

## V0 product invariants

1. PostgreSQL is the live transactional source of truth.
2. One application and one database handle multiple projects.
3. Stable identity never depends on display code, title, hierarchy path, spreadsheet row, or external task ID.
4. New stable entities and revisions use server-generated UUIDv7 values through a maintained library.
5. Parent placement, sort order, outline code, title, lifecycle, tags, and dimensions are revisioned.
6. Every revision is immutable after insertion.
7. Important historical state is represented directly by immutable revisions and baseline membership, not reconstructed solely from audit events.
8. A baseline is a whole-project snapshot referencing exact revision IDs and is immutable after creation.
9. Every material mutation belongs to a Change Set.
10. A project mutation creates at most one revision per stable entity and project sequence.
11. No application hard deletion exists in V0, except the password-gated, backup-first super-admin purge of a whole hidden project through one database function callable only by a dedicated purge login (D-103 / [ADR-049](docs/adr/ADR-049-hidden-projects-and-super-admin-project-purge.md), gate amended by D-107 / [ADR-053](docs/adr/ADR-053-install-time-admin-password-and-purge-login.md)), and the bounded retention (7 days, 100,000-row target) of the diagnosis log through one argument-free database function; that log holds no project data (D-165 / [ADR-087](docs/adr/ADR-087-diagnosis-log-and-page.md)). Removal inside a project is represented by terminal retirement.
12. A `GROUP` may have children but cannot own an active estimate in V0.
13. A `WORK_PACKAGE` is a leaf and may own at most one active estimate.
14. Groups are pure rollups. Direct estimates on parent/group nodes, control estimates, and allocation envelopes are not V0 behavior.
15. Calculations store their model version, lookup versions, validated inputs, component outputs, total outputs, rounding decisions, warnings, and trace.
16. Published calculator versions remain reproducible. The supplied censored workbook is context, not the final product specification; original-source validation is a separate evidence pass under ADR-024. Formula improvements require an explicit, separately versioned decision and never rewrite historical results.
17. Expected effort, contingency, commercial buffer, quoted effort, and actual effort are separate concepts.
18. Phases are normalized entities. Phase allocations are records, never database columns per phase.
19. Tags are versioned many-to-many relationships and are not substitutes for discipline, phase, status, or other core fields.
20. Color never carries meaning alone.
21. View mode is the default. The View/Edit switch prevents accidental edits; it is not authorization.
22. In local mode, Edit requires a named browser-local profile and every HTTP write requires an explicit valid actor, with no server-default attribution (D-097 / ADR-044). In signed-in mode, the actor comes from the verified session and local actor headers are rejected (D-190 / ADR-099). Preserve stored `LOCAL_UNVERIFIED` assurance and immutable history, omit visible assurance labels, and never present local attribution as authentication.
23. Future source imports (D-167; workbook import retired) and retained project transfer never silently coerce duplicates, invalid identifiers, bad numeric values, unsupported formulas, or ambiguous matches.
24. V0 scope is frozen by `docs/00_AUTHORITY_AND_V0_SCOPE.md`. Schema extensibility is not permission to implement future features.
25. Department/workbook labels are import provenance only. Application-facing identifiers, especially project phases, never imply department ownership.
26. Future spreadsheet and phase imports require a separate ticket under D-167 and use an explicit source format profile and reject ambiguous localized numbers, dates, percentages, or durations.
27. Resource demand is a controlled, revisioned assignment on a work package and an explicit time bucket. A percentage is an independent FTE assignment unit (`20% = 0.2 FTE`), may exceed 100%, and is never constrained to sum to 100% across resources. Do not encode it as a free-form tag.

## Project write protocol

Every project-scoped mutation follows this protocol:

1. Start a PostgreSQL `READ COMMITTED` transaction.
2. Acquire `SELECT ... FOR UPDATE` on the project row as the first project-scoped read or lock.
3. Verify the optional request id has not already committed.
4. Read the current revision pointers required by the mutation.
5. Validate submitted base revision IDs. A mismatch returns HTTP 409 without writing.
6. Compute `new_sequence = projects.change_sequence + 1`.
7. Validate the complete candidate project state affected by the mutation.
8. Insert immutable revisions already stamped with `new_sequence`.
9. Update stable-row current pointers and lifecycle mirrors conditionally.
10. Insert associations, audit event, and mutation receipt.
11. Set `projects.change_sequence = new_sequence`.
12. Commit.

Additional rules:

- A transaction creates at most one revision per stable entity.
- Repeated staged edits to one entity are flattened before commit.
- The project row lock serializes commits; concurrent users may still read and prepare edits.
- Set a bounded database lock timeout and return a retryable response when it expires.
- Batch imports are guarded by the observed project sequence and must be re-previewed if it changed.

## Baseline protocol

Baseline creation:

1. starts a `READ COMMITTED` transaction;
2. locks the project row first;
3. reads the project state after the lock;
4. validates hierarchy closure, lifecycle, calculation completeness, phase allocation, and project isolation;
5. captures the exact current revisions and `snapshot_sequence = projects.change_sequence`;
6. creates one immutable whole-project baseline for that sequence;
7. commits without changing project working state.

There is no V0 baseline-exception mechanism. Invalid state must be corrected before baseline creation.

## Technical defaults

Unless an existing repository already establishes a compatible alternative:

- current stable Next.js App Router;
- TypeScript with `strict: true`;
- Node.js runtime;
- PostgreSQL;
- Drizzle ORM with committed generated SQL migrations;
- Zod for external input and model-specific input schemas;
- Decimal.js or equivalent arbitrary-precision decimal arithmetic;
- TanStack Table and TanStack Virtual for dense grids;
- TanStack Query for interactive workspace data and mutations;
- Tailwind CSS and shadcn/ui-compatible primitives;
- Vitest for unit/domain tests;
- Playwright for browser tests;
- Docker Compose runs the application, migrations, PostgreSQL and verification tooling in
  Linux containers. For dedicated macOS gate and development work, use the
  [Mac gate host guide](docs/operations/MAC_GATE_HOST.md). For local OrbStack development,
  use the [Mac bootstrap guide](docs/operations/MAC_BOOTSTRAP.md).
  The accepted Trim scope (D-183/D-184) includes Linux-only test
  classification, the Node gate wrapper with its Docker backend, and verification database
  validation for loopback host:port. The Linux gate remains authoritative for merges and
  releases, including the nightly full gate. The Linux full gate is required on release and
  release-candidate tags and before major releases, with hosted CI subject to enablement approval.
  D-195 declined the native fast gate, six-cluster supervisor and native full gate; containers
  stay the only gate backend (revisit in #672 after the first official release).
- The Dell Linux host remains a supported production and development target. Local Linux amd64
  releases continue with the Linux full gate until the repository is public and the owner
  approves enabling the separate release workflow. D-185 sets the release target to native CI
  builds for Linux arm64 and amd64. Each publication also requires explicit owner approval.
  Any Docker host may run the local deploy via `scripts/deploy.sh` / `scripts/deploy.ps1`
  (D-171). Windows Docker Desktop is supported for
  local use/testing pending owner verification. The later macOS production profile (D-186)
  requires a separate approved spec.

Use current compatible package versions and commit the lockfile. Do not pin versions in architecture documentation.

## Code boundaries

- Keep calculators, rollups, allocation resolution, and delta arithmetic in pure TypeScript domain modules.
- Pure domain modules must not depend on React, database, clock, network, browser, or filesystem.
- Route handlers validate, call application services, and serialize. They do not contain calculations.
- Client components never access the database directly.
- The Scope/Calculations workspace is one client-side route using route handlers and TanStack Query so filters and selection survive view switching.
- Keep retained project-transfer and any future import analysis, preview, and commit separate (D-167).
- Do not add GraphQL, microservices, event sourcing, CQRS, Redis, queues, Kubernetes, or a formula DSL in V0.
- Do not use database triggers for estimation calculations.
- Database constraints/triggers may enforce immutability, lifecycle mirrors, composite project isolation, and publication immutability.

## Required checks

Before declaring a milestone complete, run and report the applicable commands:

```text
pnpm lint
pnpm typecheck
pnpm test
pnpm test:e2e
pnpm build
```

`scripts/gate.sh` uses the tiers described under "Gates". Both running tiers check the schema, clean
migrations and production dependencies. The change tier selects unit, browser and recovery tests.
For database milestones, also run migrations against a clean database and the schema-integrity tests. For UI milestones, run the application in a browser at desktop and compact-laptop widths and verify the milestone workflow.

## Definition of done

A milestone is complete only when:

- its acceptance gate is satisfied;
- relevant automated tests pass;
- migrations and generated SQL are committed;
- no silent overwrite, data loss, cross-project reference, or hidden calculation path remains;
- documentation reflects the implemented behavior;
- limitations are stated honestly;
- no future feature appears as a working-looking but inert control.

## Agent skills

### Issue tracker

Issues live in GitHub Issues on `Ullrich-Labs/ScopeSigma` (`gh` CLI); pull requests are GitHub pull requests (D-160 withdrew the GitLab move). See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: root `GLOSSARY.md` (created lazily) plus `docs/adr/`. See `docs/agents/domain.md`.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
