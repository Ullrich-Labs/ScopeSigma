# ADR-041 — Task branches, isolated task worktrees and role-based agent rules

**Status:** Accepted by the owner on 2026-10-17 (D-084). Amends the delivery workflow
of D-070 / [ADR-037](ADR-037-direct-development-and-independent-review.md); everything
else in ADR-037, including the D-083 amendment, is unchanged.

**Amended by D-095 (2026-10-31):** the Codex `gpt-6.1-sol` high-effort worker runs
`codex exec -s danger-full-access`, confined by brief to its task worktree and isolated
Compose project, and runs the full gate. Independent review is `claude-opus-5-5` high
for schema, migration, calculation, concurrency, data-integrity and security changes;
`gpt-6-astra` high for low-risk UI, docs and tooling. The `claude-opus-5-5`
orchestrator reads the diff, integrates and ships. Conflicting routing text below is
superseded; D-083 Jev triage is retired. These role-to-model IDs and invocations
mirror the owner’s global mapping (`~/.claude/CLAUDE.md`, verified 2026-10-31),
which now lists `gpt-6-astra` and the `codex exec` invocations. The global mapping
stays authoritative. Other isolation and evidence rules remain.

**Amended by D-138 (2026-11-06):** [ADR-076](ADR-076-balanced-agent-routing-and-review.md)
supersedes the D-095 model effort, speed and review routing above. The owner's global
mapping remains authoritative; permissions and isolation requirements remain.

**Amended by D-156 (2026-11-11):** a task's worktree and branch end with its merge. The owner: "I would
assume that we close and delete branches and worktrees after their work is merged into main. Please clean
this up, and maintain this better automatically in the future." After the PR merges, the remote branch is
deleted, and `scripts/dev/task-cleanup.sh <branch> --remote` archives the worktree's ignored evidence to
`~/scopedelta-evidence/<branch>/`, destroys its Compose project and removes the worktree and local branch.
The nightly gate sweeps merged leftovers; unmerged or dirty ones are only listed for the owner. Merged
`codex/...` branches are deleted too; their commits stay in `main`.

## Context

ADR-037 left the agent arrangement as a future tooling choice. Since then, development
has used Claude Code with Codex workers on `codex/<task>` branches. Several of those
worktrees shared one checkout's Compose project and databases until
[ADR-039](ADR-039-dell-linux-release-and-production-runtime.md) and the
[isolated development environment](../operations/ISOLATED_DEVELOPMENT_ENVIRONMENT.md) separated
development from the live runtime. The rules named providers ("Codex Rules") rather than
roles, so a change of model or provider would have meant rewriting project rules.

## Decision

1. **Role-based rules.** Repository rules address roles: orchestrator, implementation
   worker and independent reviewer. They do not name a provider. Exact model IDs and
   efforts belong in the owner's single role-to-model mapping in their global agent
   instructions (`~/.claude/CLAUDE.md` on the Dell host), not in the repository.
2. **Task branches.** New work uses `task/<slug>` branches created from a recorded base
   revision. Existing `codex/...` branches are historical records; they are not renamed
   or rewritten.
3. **One isolated environment per task.** Each task has one linked worktree outside the
   served checkout and one Compose project created by `scripts/isolated-dev-env.sh`.
   Repository gates run in that project's `quality` container. After the task's PR merges, the
   worktree, its local branch and the remote branch are removed (D-156).
4. **Review evidence.** The ADR-037 independent review stays mandatory for meaningful
   changes. Its record names the reviewed base and head revisions, the reviewer role and
   effective model, findings, applied fixes and re-verification.
5. **Handoff record.** `docs/DEVELOPMENT_HANDOFF.md` remains the single continuation
   record.

## Consequences

- AGENTS.md holds the ScopeDelta-specific rules; generic rules on preparation, sessions,
  model routing, review and handoff live only in the global instructions.
- A model or provider change updates only the global mapping, not repository rules.
- No product, schema, calculation, deployment or approval-gate change. Deployment,
  live data, pilot start, V0 release, off-device storage and new external services still
  need explicit owner approval.
