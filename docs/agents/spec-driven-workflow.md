# Spec-driven workflow

How work travels from an idea to a shipped change under the spec gate in AGENTS.md
(D-146 / [ADR-080](../adr/ADR-080-spec-gate-estimates-and-skill-routing.md)), with pull
requests, review-agent merge and bundles from D-147 /
[ADR-081](../adr/ADR-081-pull-requests-review-agent-merge-and-bundles.md) and the tiered gate
from D-148 / [ADR-082](../adr/ADR-082-tiered-verification-gate.md). The owner's
picture of the same flow is [way-of-working.html](way-of-working.html); keep the two in step.
Tickets are GitHub issues and changes are GitHub pull requests; commands are in [issue-tracker.md](issue-tracker.md).

## Opening a ticket

A request that arrives without a ticket takes one of three paths. Pick by size, say which
one you picked, and start it in the same reply as the gate notice.

| Request | Path | Ticket is ready when |
|---|---|---|
| **Small change**: one behaviour, about one hour or less to shipped, no schema, calculation, import or security impact | Draft a mini-ticket in chat (what changes, acceptance criteria, estimate) | The owner replies OK and the issue is published |
| **Feature or idea**: anything larger, or anything unclear | Run `grilling` and `domain-modeling` (what `/grill-with-docs` runs). Then ask the owner to type `/to-spec` and `/to-tickets` in the same thread | Spec and tickets are published and the consistency check below is clean |
| **Bug** | Run `diagnosing-bugs` until one command goes red on this bug, then draft the ticket from the diagnosis | The owner replies OK and the issue is published |

Recorded backlog items (handoff open items, `docs/09_PROJECT_PLAN.md` F-items) enter the
same way: the record is input to a ticket.

A change to frozen V0 scope or to an accepted decision also needs its decision-register
entry and ADR before coding (AGENTS.md first-action rule 6). The spec carries that decision
to the owner; it does not replace the record.

## Ticket format

Use the `/to-tickets` issue template and add one section. Every ticket has all of:

- **What to build**, from the user's perspective.
- **Acceptance criteria** as a checklist; each one is checkable in the app or by a test.
- **Estimate**, in this shape:

  ```text
  ## Estimate

  3–5 h to shipped · owner time about 20 min
  Basis: one sentence naming what drives the number.
  ```

- A link to the parent spec (omit for a mini-ticket or bug ticket).
- The `ready-for-agent` label.

## Estimates

**Hours to shipped** is elapsed time from starting the ticket to the change being live:
implementation, the required gate, independent review, fixes and deploy. Give a range.
**Owner time** is the attention the owner spends: answering questions and accepting the result.

The owner sees the estimate, unasked, at four moments:

1. In the mini-ticket draft or the `/to-tickets` breakdown, per ticket and as a total for the spec.
2. In the published ticket body.
3. In the first line of the reply that starts work on a ticket.
4. At close: comment `Actual: <hours> to shipped (estimate <range>)` on the issue.

Base the range on the `Actual:` comments of closed tickets of similar size; until three
exist, label the estimate `uncalibrated`. When work passes the upper bound by half, tell
the owner at that moment with the new range and the cause.

A bundle (see **Bundles** below) keeps one estimate per ticket and adds one line for the
shared gate, review and deploy, for example `Bundle overhead: <range> h · owner time <minutes>`.

### Calibration (#54, 2026-11-12)

Twelve closed tickets (eleven with measured elapsed time) show that time to shipped depends mostly on the number of full-gate runs, review-fix
rounds and merge-queue waits, not on the size of the edit. Small docs, operations and tooling work was
overestimated two to four times. Build the range from these parts:

| Part | Hours |
|---|---|
| Docs, records or operations change with gate NONE (review and merge included) | 0.5 |
| Otherwise, the work itself | 0.5 |
| Each expected full-gate run, including a rerun after a rebase or review fix | 0.5 |
| Each likely review-fix round | 0.5 |
| Stateful or destructive tooling (deletes data, worktrees, branches), which draws several high-severity review rounds | +1 |
| In a parallel run, each ticket that merges before this one (rebase and re-gate) | +0.5 |

Give a range of about ±30% around the sum. For an overnight run, estimate the critical path, not the sum of
the ticket estimates: the longest ticket's own work, plus one gate and one merge review for every serialized
merge after it, plus the dependent steps that wait for all merges (for example a deploy or a history rewrite).

| Ticket | Kind | Estimate | Actual (see the ticket's `Actual:` comment) |
|---|---|---|---|
| #35 | operations record, gate NONE | 1–1.5 h | 0.4 h |
| #32 | operations docs, gate NONE | 1.5–2.5 h | 0.6 h |
| #24 | tests and comments, one gate | 45–60 min | 35 min |
| #51 | small script fix, one review fix, one full gate | 1–1.5 h | 0.7 h |
| #27 | install guide, one review fix, gate restart | 45–75 min | 70 min |
| #39 | README, gate NONE, two review rounds | 1–1.5 h | 1.3 h |
| #18 | release, four gate starts, deploy | 1.25–2 h | 1.6 h |
| #44 | scripts regrouped, one full gate, deploy | 3–5 h | 1.0 h |
| #46 | history rewrite operation, two passes | 1.5–2.5 h | about 1 h agent time (elapsed time not measured; not used for calibration) |
| #45 | destructive cleanup tooling, four high-severity rounds, two gates | 3–4.5 h | 2.3 h, plus 0.8 h one-time sweeps |
| #42 | CI file in a parallel run | 2–4 h | 3.3 h (1.2 h work, rest merge queue) |
| #43 | records consolidation, refused merge review, three rebases | 4–6 h | 4.8 h |

Close every ticket with an `Actual:` comment that gives time to shipped, owner time and, when the actual
falls outside the range, the main cause. Refresh this table and the parts after about ten more closed tickets.

## Two checks around the spec

Borrowed from GitHub Spec Kit (`checklist` and `analyze`); both are read-only and reported in chat.

- **Requirements check, before `/to-spec` publishes.** Every user story has an actor and a
  benefit; every behaviour has an acceptance criterion; out-of-scope is stated; each open
  question is either answered by the owner or listed as open. Fix gaps by asking the owner.
- **Consistency check, after `/to-tickets` publishes.** Every user story is covered by at
  least one ticket; every ticket traces to the spec; nothing contradicts the V0 invariants,
  `docs/00_AUTHORITY_AND_V0_SCOPE.md` or an ADR; blocking edges have no cycle. Report a
  short coverage table. Building starts on a clean result.

## Building a ticket

A confirmed mini-ticket or bug ticket is built in the thread that opened it. Tickets from
`/to-tickets` each get a fresh thread, which the owner starts with `/implement #<number>`.
AGENTS.md "Task workflow" governs the build, with these bindings:

- Branch `task/<issue-number>-<slug>`; commit messages reference `#<issue-number>`. A
  bundle is the exception (see **Bundles** below).
- The implementation worker builds with `tdd`: one failing test first, then the code that
  passes it, one vertical slice at a time. A worker whose harness lacks the skills gets
  that discipline written into its brief. Every brief names the ticket.
- Where any skill and AGENTS.md differ, AGENTS.md wins: task isolation, worker limits and
  approval boundaries hold under every skill. The worker leaves committing to the
  orchestrator, who commits on the task branch and deploys under the existing gates.
- On ship, fold lasting behaviour into `docs/` (definition of done), close the issue with
  the shipped revision and the `Actual:` comment.

### Worker brief for records, handoff and tooling PRs

Paste this paragraph into the worker brief (D-188).

> Follow the [records PR checklist](operating-policy.md#records-pr-checklist).
> Keep the handoff accurate after merge, put history in the monthly delivery log, and record
> review evidence on the PR or in the delivery record. Omit host name, account handle, brand
> and private path literals. Check related docs for conflicting statements. Obtain the owner's
> `Protected paths:` authorization before editing protected paths where the rules require it.
> If `main` has moved, rebase without merge commits and use `--force-with-lease` on your own
> rebased branch. Check new D-, ADR- and migration numbers before pushing. The merge reviewer
> checks them again before merging. Include the ticket or decision (or the PR or deploy whose
> records are being updated), base and head SHAs, estimated and actual hours including review
> rounds, and attribution lines in the PR body.
> As the final verification step after pushing the final head, including after a rebase, run
> `scripts/gate.sh --base <recorded base>`. The script computes the tier from
> `config/gate/gate-map.json` and posts
> `scopesigma/gate`. Tier none applies only when the script computes it. The final head needs
> a successful status. For D-163 carry-over, submit the evidence from a passed head of this PR for review.
> The merge reviewer verifies the records-only delta and posts the status using
> `scripts/gate-status.sh carry-over`.

### Gate tier

D-202 / [ADR-106](../adr/ADR-106-per-change-gate-and-nightly-net.md). In the task worktree,
run `scripts/gate.sh --base <recorded base>`. Add `--plan` to see the tier and selection without
running checks. The gate includes uncommitted and untracked paths in the plan, classifies paths
using `config/gate/gate-map.json` and explains the choices.

| Tier | Selected when | Runs |
|---|---|---|
| **none** | a nonempty diff contains only class-`none` paths | no checks, with a status for a clean head |
| **change** | at least one change-class path and no full-class or unmapped path | static checks, the core unit set plus selected files and groups, one build, then browser `@smoke` cases, `@core` cases in mapped specs. Changed specs and mapped specs without runnable tags run whole. Recovery and F-19 run on path triggers |
| **full** | `--full`, a release/RC tag on HEAD, an empty diff, an unmapped path or any full-class path | `pnpm verify`. The computed full tier retains path selection for optional tooling and release suites and F-19. Forced, release and nightly runs include them |

The change tier overlaps static checks, unit and build when the resource budget allows
and cancels remaining work after a terminal failure. A resource error may retry the
affected work before reaching that decision. Typecheck follows the build, and browser checks follow typecheck. Static imports,
literal repository inputs and explicit path triggers pick additional unit tests. A guard checks
trigger coverage. Per-change test rules cover changed `src/**/*.test.ts` files. The complete run
checks the full unit-test inventory. See [Gate tuning](operating-policy.md#gate-tuning) for deadlines,
budget warnings and the parity check.

F-19 uses `config/gate/performance-lane.json`. In full verification it runs after unit and
recovery and may overlap browser work when CPU and memory permit. In the change tier it runs in the unit lane
after the selected unit tests and any selected recovery tests. `--plan` prints the decision and
reason. In full verification a planned skip is recorded as `NOT_RUN`, the unit aggregate is
`PASS_WITH_SKIPS` and an otherwise successful gate posts `full PASS (performance lane skipped)`.
See the [isolated development guide](../operations/ISOLATED_DEVELOPMENT_ENVIRONMENT.md#tiered-gate)
for concurrency and measurement.

`gate.sh` posts the `scopesigma/gate` commit status on the exact gated head after copying
the record (including a success for tier none). Push the branch before the final gate.
If the head was not pushed, or GitHub was unavailable, the warning and `gate-status.json`
record the outcome. Retry with `scripts/gate-status.sh from-record <evidence dir>` after pushing.
`gate.sh` records the exit code in `gate-exit` after finalizing the evidence.
The status helper checks that exit when posting, retrying or carrying over a status and
refuses pending evidence and individual shard records. Retries and carry-over still accept
older evidence without `gate-exit` for tiers other than change. Each GitHub request has a 30-second timeout by default.
Set `GATE_STATUS_GH_TIMEOUT` to override it with 0.001 to 99.999 seconds, written with one
or two integer digits and up to three decimal places.
GitHub transport failures leave the gate exit code unchanged. If the status helper rejects the
evidence of a clean gate that would otherwise pass, the wrapper records an evidence-collection
failure, rewrites `gate-exit` and attempts to post failure. An unsharded run uses the copied gate
record's tier only when its head matches the gated revision. A wrong-head record is treated as
missing evidence. A gate with uncommitted changes posts no status.
Docs-only and rules-only PRs run no checks but still run `scripts/gate.sh --base <base>` on their
pushed final head. Before pushing to `main`, merge-check requires a successful gate status on that head
at or above the tier computed from the pinned `origin/main` tree. A `change` pass must name
that same base. The tier-none status reads `none: records/docs only` and may include an evidence path.
Status descriptions that include evidence paths use worktree-relative paths. A successful change
status is `change PASS · <seconds> s · <unit cases> unit · <browser tests> browser · base <12-hex SHA>`,
with ` · WARN <lane> +<n> %` when a growth warning fits the status length limit. The status record
also carries the full base and head. A carry-over description begins `carry-over <12-hex source SHA> · `.
A pass after reducing worker counts can include ` · downscaled browser 5→3` in
its description. Commit status values are `success` for passed or records-only
gates, `failure` for other terminal failures, and `error` with
`gate runner error: resource` for exhausted runner resources. An `error` is
insufficient for carry-over, merge, or deploy.

Use `--full` on release and release-candidate tags and for complete verification before a served
deploy unless the exact revision already has `full PASS (complete)`. Forced-full merge checks
and release or release-candidate tags require that same status. The status writer attests to
complete coverage when the performance lane and every optional unit suite ran. A computed-full
pull request may use an ordinary full pass. The gate log and `gate-run.json`
go to `reports/private/gate/<head>-<time>/`. The full gate also copies the matching
`verification-run.json`. For a standalone full verification in the isolated project,
use `docker compose --profile tools run --rm --build quality`. The default evidence
milestone is `m7`. Name the tier and evidence path in the PR body.

The nightly full gate on `main` (`scripts/nightly-gate.sh`, docs/11 "Nightly full gate") opens
or updates one `gate-red` issue on verification failure. While one is open, deploy only
its fix or a rollback. A resource error gets a separate minimum-worker retry and, if
it persists, an issue under `gate-runner-error`. See [ADR-107](../adr/ADR-107-adaptive-gate-runner.md).

### Pull request, review and merge

D-147 / [ADR-081](../adr/ADR-081-pull-requests-review-agent-merge-and-bundles.md). Every
change reaches `main` this way, docs-only and rules-only included. Never update `main` outside
this procedure; only the merging review agent pushes the verified fast-forward of the reviewed PR head.

Use `config/github/ruleset-protection-probe.json` to test `main` protection on a
throwaway `protection-probe/**` branch. The temporary ruleset applies the same rules
with no bypass actors, so it can verify that GitHub refuses a fast-forward without
the required status, a force push, and branch deletion without touching `main`.
The parity test keeps the probe aligned with the checked-in `main` rules.
Original probe results.

1. **Commit and push.** The orchestrator commits the worker's diff on the task branch and
   pushes the branch (`git push -u origin <branch>`).
2. **The orchestrator opens the PR** against `main` (`gh pr create --base main`). Write the body with the `pr`
   skill where the harness has it. The body names the ticket(s), or the decision entry for an
   exempt rule change (a records-only PR names the PR or deploy whose handoff, delivery or
   deployment records it carries; such records may instead ride on the next PR); the recorded base and head revisions; the gate result on the final head,
   or "docs only, no gate"; and the estimate.
3. **Review on the PR.** The risk-tiered reviewers of AGENTS.md (tiers unchanged) post their
   findings as PR comments (`gh pr comment`). Fixes are pushed to the same branch; re-checks
   are posted on the PR. The review-evidence record may link the PR instead of repeating the
   findings, but still records base and head, reviewer role and effective model.
4. **A separate review agent merges.** A fresh agent session, neither the implementation
   worker nor the orchestrator, runs the `mattpocock-skills:code-review` skill (Standards and Spec axes) from the
   recorded base with the ticket(s) as spec (the decision entry for an exempt rule change), and posts the result on the PR. It merges when all
   hold:
   - a successful status on the final head meets or exceeds the tier computed from the pinned `main`
     tree. A full pass satisfies a change requirement. A change pass must name that pinned base and
     cannot satisfy a full requirement. D-163 carry-over is allowed as described below;
   - every reviewer finding is resolved or explicitly accepted on the PR;
   - the branch is up to date with `main`.
   - every D-, ADR- and migration number the PR adds is still free on current `main` (D-173 /
     [ADR-093](../adr/ADR-093-rework-prevention-rules.md) decision 2); if one is taken, the branch is
     renumbered (migrations regenerated) and the gate re-runs where required before the merge.

   If any condition fails it does not merge and reports on the PR. It needs no owner approval
   (D-093 standing approval); the owner receives the PR link.
5. **Merge by fast-forward**, so `main` ends on exactly the reviewed and gated head (or its D-163 carry-over head). The review agent works in the clean
   `main` checkout, never in a task worktree, and holds the ship lock across steps 1–4 as one
   critical section, so a merge cannot collide with a deploy, rollback or image cleanup: run the
   steps inside one `flock -w 7200 <operator-home>/tmp/scopesigma-ship.lock bash -c '…'`, or open the
   lock on a descriptor (`exec 9><operator-home>/tmp/scopesigma-ship.lock && flock -w 7200 9`) and
   release it with `flock -u 9` after step 4. It releases the lock before handing off the deploy:
   1. `git fetch origin`; read the PR head SHA and confirm it equals the reviewed SHA and, where a
      gate is required, the gated SHA or its D-163 carry-over SHA (see **Gate carry-over** below).
   2. Confirm local `main` equals `origin/main` (if it is only behind, `git merge --ff-only origin/main`
      first) and `origin/main` is an ancestor of that SHA.
   3. Verify the required `scopesigma/gate` status and any base binding for the fast-forward push.
      `git merge --ff-only <sha>`, confirm `HEAD` equals it, then `git push origin main` (never forced).
   4. Confirm `origin/main` equals the SHA and the PR shows as merged, then hand off the deploy.
   5. Delete the PR's remote branch (`git push origin --delete <branch>`) unless GitHub already
      deleted it (D-156).

   On any mismatch, a rejected push or a changed head: stop and report on the PR. Never bypass
   protection or change repository settings to complete the merge. No squash or
   rebase merges: they create revisions the gate never saw. When a branch update or a review fix
   changes the final head, the required gate re-runs on the new head and the affected review areas
   are re-checked (docs-only and rules-only changes run no checks, only the tier-none status run).

   **Gate carry-over (D-163).** A gate that passed on head *H* stays valid for the final head *H′*
   when every path in `git diff --no-renames --name-only H H′` is a records path: `logs/**`, `docs/DEVELOPMENT_HANDOFF.md`, `docs/02_DECISION_REGISTER.md`, `docs/adr/**`, `docs/agents/**` and `AGENTS.md`. Gate class `none` is not enough: some `none` docs are
   test inputs (`docs/operations/pilot/launch-checklist.md`, the runbooks). `--no-renames` lists a renamed file under both paths, as `scripts/gate.sh` does, so
   code moved into a records path cannot pass as records-only. The scripted merge check requires
   the earlier gated head to be an ancestor of the final head and to have a matching direct pass.
   Carry-over preserves tier and base. A change pass carried to a new head still needs to match
   the pinned `main` base. The author, in a clean
   worktree at *H′*, runs `node scripts/dev/check-doc-links.mjs` and posts on the PR both SHAs, the
   path list and a link to the passed gate record of *H*. The review agent runs
   `scripts/gate-status.sh carry-over --from <H> --to <H′> --record <evidence dir of H>`;
   the helper runs `git diff --no-renames --name-only H H′` itself, checks the records set,
   confirms a clean passed record naming *H*, and posts success on *H′*. Use only this helper,
   never hand-typed status API calls. Then treat *H′* as the approved carry-over SHA in step 5.1. Any other path
   between *H* and *H′* means the computed gate re-runs on *H′*. Release and release-candidate tags
   keep their own `--full` run.
6. **Deploy.** The orchestrator (or its deploy executor) deploys from clean `main` under
   D-080 / ADR-039, after the merge, where the change affects the runtime. The deploy takes the
   ship lock on its own, separately from the merge, names the merged revision it ships (the SHA
   confirmed in step 5.4), and stops and reports if `origin/main` has moved past that revision.
   Before any live Compose command, verify the local `.scopesigma-served-checkout` file
   using the [deploy marker check](../11_OPERATIONS_BACKUP_AND_SECURITY.md#served-checkout-guard-marker);
   a missing or invalid marker stops the deploy.
7. **Clean up** (D-156). After the deploy, or after the merge where nothing is deployed, the
   orchestrator runs `scripts/dev/task-cleanup.sh <branch> --remote` from clean `main` (add
   `--dry-run` first to see what it will do). It copies the worktree's ignored evidence to
   `~/scopesigma-evidence/<branch with / as ->/`, destroys the isolated Compose project, removes the
   worktree and deletes the local and remote branch. It refuses an unmerged branch, a dirty, locked or
   detached worktree, an unrecognised `.env` and a failed copy; report a refusal in the handoff.
   `KEEP <branch>: foreign-owned files: <paths>` means a path has another owner, a directory lacks
   read/write/execute access, the worktree's parent lacks write/execute access, or `find` could not complete its scan. This check runs before destroy
   and archiving, including in `--dry-run`, and repeats immediately before removal. The owner can
   run `sudo chown -R "$USER" <worktree>` (and restore directory permissions if needed), then rerun
   cleanup. For an already half-removed folder, after recovering any remaining evidence, the owner
   can run `sudo rm -rf <worktree> && git worktree prune`. The script never uses sudo; this KEEP is
   owner follow-up, not a sweep failure. The nightly gate sweeps merged leftovers with
   `--sweep --remote` and lists what it kept.

### Bundles

A bundle branch `task/<slug>` may carry several tickets when the owner agreed the bundle. The
single-ticket branch stays the default.

- Each ticket is its own commit or commit series referencing its `#<issue-number>`.
- After each change, run only the directly relevant checks: lint, typecheck and the tests of
  the touched area.
- Run `--full` on the final bundle head from the recorded bundle base, followed by one PR,
  review and merge. `wave train-step` requires a complete pass.
- Before a served deploy, run the complete checks at the exact revision being deployed or verify
  its existing full pass. A later records-only head can use D-163 carry-over.
- Docs-only and rules-only changes run no checks, but still need a PR and the tier-none status run.

## Skills by situation

| Situation | Skill |
|---|---|
| A design question needs to be seen or tried | `prototype`, in its own worktree on a `prototype/<name>` branch with synthetic data; kept as a record, merged nowhere. What it teaches enters the product through a ticket |
| A fact about a library, API or standard is needed | `research` |
| A term is fuzzy or a hard-to-reverse decision appears | `domain-modeling` (glossary and ADR) |
| A change touches authentication, access, secrets, input parsing or file handling | `security-review`; without the skill, review those areas by hand and say so |
| Opus reviews a UI change | `design-skills:design-critique`, `design-skills:accessibility-audit`; without them, the UI review checklist in AGENTS.md alone |
| A PR body is written | `pr` |
| A PR is ready to merge | `code-review`, run by the merging review agent (see **Pull request, review and merge**) |
| A step only the owner can perform | `wizard` |
| Raw incoming issues the agents did not write | owner types `/triage` |
| A session went badly | owner types `/retro` in that session |
| Spare capacity, every week or two | owner types `/improve-codebase-architecture` |

Left unused on purpose, because each duplicates a chosen path: `/implement-spec` (parallel
writers on one branch), `/handoff` (the record is `docs/DEVELOPMENT_HANDOFF.md`),
`product-management:write-spec`, `engineering:code-review`, and Spec Kit's own pipeline.

Before running examples, replace angle-bracket placeholders with the installation values
kept in the private site record (available to the operator).
