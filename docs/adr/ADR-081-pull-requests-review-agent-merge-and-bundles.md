# ADR-081 — Pull requests for every change, merge by a separate review agent, and bundled verification

**Status:** Accepted by the owner on 2026-11-10 (D-147): "Use PR feature for every future
change, and PR review." / "A separate review agent using the matt peacock review skill can
merge the PR." / on bundling: "I agree." Amends the delivery workflow of D-070 / ADR-037,
D-084 / ADR-041, D-093 / ADR-043 and D-146 / ADR-080. Product scope, model routing
(D-138 / ADR-076), review tiers, gates and permission gates are unchanged.

**Amended by D-156 (2026-11-11):** after confirming the merge, the review agent deletes the PR's remote
branch; after any deploy the orchestrator removes the task's worktree and local branch with
`scripts/dev/task-cleanup.sh <branch> --remote` (decision 4).

**Amended by D-163 (2026-11-12):** a gate that passed on an earlier head *H* of the PR carries over
to the final head *H′* when every path in `git diff --no-renames --name-only H H′` is a records path (`logs/**`, `docs/DEVELOPMENT_HANDOFF.md`, `docs/02_DECISION_REGISTER.md`, `docs/adr/**`, `docs/agents/**` and `AGENTS.md`), for example after a rebase over records only or a delivery record
added after the gate. The author posts the path list and both SHAs; the review agent re-runs the
diff and merges *H′* as the approved carry-over SHA (decisions 3 and 4).

## Context

The product review on 2026-11-10 requested a visible review
trail: until now the orchestrator committed, fast-forwarded `main` and pushed directly, and
review findings lived only in the handoff record or a delivery report. The owner also wants
several small tickets to share one full gate run, review and deploy, because the full gate
takes long relative to a small change.

## Decision

1. **Every change reaches `main` through a pull request.** Task branch, push the branch, open a
   PR against `main`, review on the PR, merge, then deploy from `main` where the change affects
   the runtime. `main` is never updated outside this procedure, docs-only and rules-only changes
   included; only the merging review agent pushes the verified fast-forward of the reviewed PR head. The PR body
   names its ticket(s) (or the decision entry for an exempt rule change; a records-only PR names
   the PR or deploy whose handoff, delivery or deployment records it carries, or those records ride on
   the next PR), the recorded base and head revisions, the gate result on the final head (or "docs only, no gate") and the estimate.
2. **Review happens on the PR.** The risk-tiered independent reviewers of AGENTS.md post their
   findings as PR comments. Fixes are pushed to the same branch; re-checks are posted on the PR.
   The review-evidence record (handoff entry or a dated section of the private operating record, D-157) may link the PR
   instead of repeating the findings. It still records base and head, reviewer role and effective
   model.
3. **A separate review agent merges.** A fresh agent session that is neither the implementation
   worker nor the orchestrator runs the `mattpocock-skills:code-review` skill (Standards and Spec axes) on the PR
   from the recorded base, with the ticket(s) as spec (the decision entry for an exempt rule change), and posts the result on the PR. It merges
   when all hold: the required gate passed on the final head, or on an earlier head with only records
   paths changed since (D-163) (docs-only and rules-only changes are exempt from the gate); every reviewer finding is resolved
   or explicitly accepted on the PR; the branch is up to date with `main`. It needs no owner
   approval to merge (D-093 standing approval); the owner receives the PR link. If a condition
   fails it does not merge and reports on the PR. This replaces the orchestrator running
   `code-review` before review. The orchestrator still commits the worker's diff on the task
   branch first, because the skill reviews commits only.
4. **Merge keeps the gated revision.** Merge by fast-forward so `main` ends on exactly the head the
   gate ran on, or on its D-163 carry-over head, which differs from it only in records paths. In the clean `main` checkout, holding the ship lock
   (`<operator-home>/tmp/scopedelta-ship.lock`, shared with deploy, rollback and image cleanup) across
   all merge steps as one critical section and releasing it once the merge is confirmed, before the
   deploy, the review agent fetches, pins the PR head SHA and
   confirms it equals the reviewed and (where required) gated SHA or its D-163 carry-over SHA, confirms local `main` equals
   `origin/main` (a local `main` that is only behind first catches up with
   `git merge --ff-only origin/main`) and is an ancestor of that SHA, runs `git merge --ff-only <sha>`, pushes `main`
   without force, and confirms `origin/main` and the PR's merged state. On any mismatch it stops and
   reports. GitHub marks the PR merged. No squash or rebase merges, which create revisions the gate
   never saw. When a branch update or review fix changes the final head, the required gate re-runs
   on the new head (docs-only and rules-only changes are exempt from the gate), unless every path
   changed since the gated head is a records path (D-163: the gate result carries over). Deploy stays with the
   orchestrator (or its deploy executor) from clean `main` under D-080 / ADR-039, after the merge. The
   deploy takes the ship lock separately, names the merged revision it ships and stops if `main` has
   moved past that revision. Once the merge is confirmed, the review agent deletes the PR's remote branch
   (unless GitHub already did). After the deploy, or after the merge where nothing is deployed, the
   orchestrator runs `scripts/dev/task-cleanup.sh <branch> --remote` from clean `main`: it archives the
   worktree's ignored evidence, destroys its Compose project and removes the worktree and local branch,
   refusing anything unmerged or dirty (D-156).
5. **Bundles.** One bundle branch (`task/<slug>`) may carry several tickets when the owner agreed
   the bundle. Each ticket is its own commit or commit series referencing its issue. After each
   change only the directly relevant checks run (lint, typecheck, tests of the touched area). The
   full gate runs on the final bundle head rather than after each ticket (a later change to that
   head means a new run), followed by review on the one PR, one merge and
   one deploy. Nothing from the bundle is deployed before the full gate passed on the final head.
   The single-ticket branch `task/<issue-number>-<slug>` stays the default. Estimates stay per
   ticket, plus one line for the bundle's shared gate, review and deploy. Docs-only and rules-only
   changes are exempt from the gate but still need a PR.

## Consequences and validation

Every change now has a PR holding its scope, base and head, gate result, review findings and
merge, which is the requested review trail. A change costs one push and one PR more
than before; a bundle saves full gate runs and deploys.

Honest limits:

- This is an instruction to agents, not a mechanical lock. The repository is private and branch
  protection on `main` is not configured; turning it on is a separate owner decision.
- Agents act through the owner's GitHub account, so the review agent's result is a PR comment,
  not a GitHub "approval".
- The repository stays on GitHub (D-160 withdrew the planned GitLab move). The rule itself is
  platform-neutral.

Documentation and rules only: no application, schema, migration or deployment change. One
independent Astra review applies; as a rules-only change it is exempt from the gate.

Before running examples, replace angle-bracket placeholders with the installation values
kept in the private site record (available to the operator).
