# ADR-043 — Standing approval to ship completed tasks and clean up environments

Status: Accepted by the owner on 2026-10-30. Decision: D-093. Amends the live
boundary in AGENTS.md and D-080 / ADR-039 deployment approval.

> **Amended by D-147 / [ADR-081](ADR-081-pull-requests-review-agent-merge-and-bundles.md)
> (2026-11-10):** a completed change reaches `main` through a pull request that a separate review
> agent merges by fast-forward; the orchestrator no longer fast-forwards and pushes `main` itself,
> and deploys from clean `main` after the merge. The standing approval and cleanup below are unchanged.

> **Amended by D-156 (2026-11-11):** the worktree no longer remains after `destroy`. After the merge
> (and any deploy), `scripts/dev/task-cleanup.sh <branch> --remote` archives the worktree's ignored
> evidence to `~/scopedelta-evidence/<branch>/`, destroys the Compose project and removes the worktree,
> the local branch and the remote branch. The statement below that the worktree remains describes
> `isolated-dev-env.sh destroy` alone.

## Context

Each completed task stopped twice for separate owner approval: to fast-forward and
push `main`, then to deploy. The owner found this wasted time and accepts the risk.
Isolated environments and Docker build cache also accumulated (about 35 GB of images
and 34 GB of cache on 2026-10-30) because teardown was manual.

## Decision

1. When a task is complete, the orchestrator proceeds without asking: commit,
   fast-forward `main` in the served checkout (`umask 022`), push, and deploy.
   Complete means the M7 gate passes on the final content and the independent review
   has no open blocker. Deployment follows the latest deployment record:
   - record the project counters, tag rollback images and build from `git archive`;
   - take a backup with the new operations image;
   - update `SOURCE_*`, restart only `pilot`, and run the probes;
   - write a deployment record.
   Docs-only commits are pushed without a deployment when the runtime is unchanged.
2. A failed probe or a changed project counter triggers an immediate rollback:
   previous images and `.env`, recorded and then reported. If the rollback would also
   need a database restore (after a migration), stop and ask the owner before
   restoring. Amended for Entra deployments by [D-193 / ADR-102](ADR-102-authorization-preserving-rollback.md).
3. These still need explicit owner approval:
   - pilot start, V0 release, off-device storage and new external services;
   - live-data changes outside a deploy (manual data edits, restores);
   - destructive database actions.
   An additive migration that is part of a gated, reviewed task is deployed with it,
   after the pre-deploy backup. A migration that drops, rewrites or deletes existing
   data counts as a destructive database action and needs approval.
4. When a task's isolated environment is no longer needed (after deployment, or when
   the task is abandoned), the orchestrator runs `scripts/isolated-dev-env.sh destroy`
   in that worktree. This removes the project's containers, volumes and images, and
   prunes the unused Docker build cache. The worktree, its `.env` and bind-mounted
   files remain.

## Consequences

- Fewer interruptions. A defect that passes the gate and review reaches live sooner;
  rollback images, the pre-deploy backup and the rollback step in each deployment
  record mitigate this.
- Pruning the shared build cache makes the next build of any environment slower;
  running builds are not affected.
