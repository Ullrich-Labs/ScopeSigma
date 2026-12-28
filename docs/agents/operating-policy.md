# Operating policy

How agents work on ScopeSigma: routing, review flow, limits, retention, gate tuning and record
formats. Durable product, data, architecture, release and approval-boundary decisions stay in the
[decision register](../02_DECISION_REGISTER.md) and the ADRs (D-173 /
[ADR-093](../adr/ADR-093-rework-prevention-rules.md)).

Each section is **replaced in place** when the owner changes it, with the date and the owner's
words; Git keeps the history (`git log -p docs/agents/operating-policy.md`). A change gets a
one-line register row and no ADR, and each topic changes at most once a week unless a defect or an
owner instruction forces it. Operating rules that still live in AGENTS.md, the register and
ADR-076/077 stay there until their move ticket ships; where they conflict with this file, the
newer owner decision wins.

Hosts are named by role, never by host name (D-197): the fastest gate host, the production host
and the secondary agent server. The owner's private server list maps each role to a machine; square
brackets in quoted owner words mark a host name replaced by its role.

## Review flow for pull requests

Owner decision 2026-11-18 (D-176, replacing the D-174 wording of this section), after the Wave 4 usage review:
the owner approved the coordinator's "Wave 5 routing trial" with one change, verbatim: "I approve the trail with one
change, Opus 5.5 stays the orchestrator. Be sure to: Script the mechanical steps. Run shorter orchestrator sessions, one
per ticket batch." Evidence: delivery log and the Wave 4
usage analysis (97 delegated runs for 10 PRs; 20 Fable triage runs; zero escapes). Trial from Wave 5; review it at the
next wave close against escapes, fix rounds and re-checks per PR.

1. **Size each ticket** when it is prepared: **S** = tooling or tests, estimate ≤ 2 h, not deploy-relevant; **L** =
   deploy-relevant, security, data integrity, migrations, imports or isolation guards. The brief uses the ticket
   template: every acceptance item including scope-addition comments, named checks as failing tests first, design rules
   stated up front, out-of-scope list.
2. **Worker:** Sol (`gpt-6.2-sol`, standard speed) at **medium** effort for tickets estimated ≤ 1 h, **high** otherwise.
3. **Review:** open the PR and run the computed tier on the fastest gate host, on the final head
   from its recorded base. **S:** one reviewer, the
   Sol pre-filter (`gpt-6.2-sol`, high). **L:** the Sol pre-filter plus Astra (`gpt-6.2-astra`, medium); add one Opus
   review only for deploy-relevant or security changes. Use the bundle and deploy requirements below (D-202).
4. **Triage:** a review arbiter decides every finding; see [Proportional review](#proportional-review-d-217)
   (D-217, replacing the orchestrator rubric and the Fable disagreement triage).
5. **Fix round:** the worker fixes only the arbiter's FIX list; the re-check covers **only the changed lines**
   and those FIX items. Small re-check fixes by the orchestrator stay allowed and are re-checked the same way.
6. **Merge:** the scripted merge check (#384) verifies the ADR-081 mechanical conditions. The
   exact head needs a pass at or above the computed tier or a valid D-163 carry-over. Any change
   pass must match the pinned `main` base. The script also checks fast-forward, protected paths,
   free numbers and the review record. A fresh Opus agent then takes a short look at the diff against the ticket and pushes the fast-forward under the ship lock. This replaces the full
   multi-agent `code-review` run at merge (AGENTS.md "Pull requests and bundles" and ADR-081 for the duration of the
   trial; the newer owner decision wins).
7. **Orchestration (D-177, owner 2026-11-19: "I approve the Sonnet 5.5 Low orchestrator."):** Claude Sonnet 5.5
   (effort low) is the orchestrator. Opus 5.5 (medium, Fast off) builds decision packets from raw evidence and does
   design and hard reviews. Mechanical steps (gate queue and rebase, records, review tables, carry-over, merge
   conditions) run through the [scripts of #384](../../scripts/dev/wave/README.md). One orchestrator session per
   ticket batch; a batch ends with the handoff, and the next batch starts a fresh session.
   Under D-179 (owner 2026-11-19, Wave 6b: "Yes, proceed with this"), start long commands such as gates and
   waits on files or PRs with the harness background option. The coordinator calls `t3_background_wait` on the
   returned task ID. Never use `nohup` or detached processes. Track delegated children natively. Stall detection
   uses tracked waits and `task_status`; the file-activity stall watchdog is retired (D-180). Before running
   `wave gate-run`, rebase if its base is not already an ancestor of the head.
   Under D-180 (owner 2026-11-19, #421 ADJUST): a session batches at least 3 code tickets where the backlog
   allows. The 4 M token limit per PR counts code PRs only; records phases are reported separately. The dispatcher
   brief carries the git identity environment variables (`GIT_AUTHOR_*`, `GIT_COMMITTER_*`) because the fastest gate
   host has no git config.
8. **Gate host:** no heavy worker runs (Playwright repeats, stress loops) on the fastest gate host while a gate
   runs there; such runs take the gate lock or move to another host.

Worker and reviewer briefs must keep temporary snapshots in an ignored directory inside the task
worktree. Use [`scripts/dev/review-snapshot.sh`](../../scripts/dev/review-snapshot.sh) for routine
read-only checks and avoid inline `trap` and pipeline chains or `bash -lc` wrappers. Pass a revision
to check committed content, or use `--worktree --paths <path>...` to include modified and untracked
files from the current worktree in a fix-round check. The helper accepts only
`python3 -B scripts/dev/<name>-test.py`, `scripts/dev/<name>-test.sh`, `git diff --check`, and
`bash -n <relative path>`. Run only trusted test files because they execute with the caller's
permissions. Keep active snapshot directories in place until the helper exits. Cleanup assumes
another process under the same user does not rename or replace an active snapshot inside `.tmp/`.
Write logs by running an allow-listed command plainly and redirecting from the orchestrator or a helper, not from an inline `bash -lc` script with redirects or `if` blocks, which cannot be allow-listed.

### Records PR checklist

Owner decision 2026-11-23 (D-188). Use this checklist when opening records, handoff or tooling PRs.

- Close each batch with a single handoff or monthly delivery entry covering its tickets, gate, review, and any open work
  (D-196). Keep the handoff current and use the monthly delivery log for history (D-157). Link to review evidence on
  the PR or in the batch entry (D-070 / D-147).
- Omit literal host names, account handles, brand names and private paths (D-173).
- Check new D-, ADR- and migration numbers against current `main` before pushing. The merge reviewer
  confirms they are still free before merging (D-173).
- If `main` has moved, rebase the task branch onto it without merge commits. Use
  `--force-with-lease` when updating your own rebased branch.
- Search the docs for statements about the same fact and check that they agree.
- Put the ticket or decision (or the PR or deploy whose records are being updated), base and head
  SHAs, estimated and actual hours including review rounds, and attribution lines in the PR body.
- Before editing a protected path, obtain owner approval in the ticket's `Protected paths:`
  authorization where required by the protected-path rules.
- The merge reviewer runs merge steps and the orchestrator runs `scripts/dev/task-cleanup.sh`
  on the Linux dev host for `flock`, Bash 4 and GNU `realpath`.
- As the final verification step after pushing the final head, including after a rebase, run
  `scripts/gate.sh --base <recorded base>`.
  The script computes the tier from `config/gate/gate-map.json` and posts `scopesigma/gate`.
  Tier none applies only when the script computes it. The final head needs a successful status.
  For D-163 carry-over, the author submits the evidence for review. The merge reviewer verifies the
  records-only delta from a passed head of the same PR and posts the final-head status using
  `scripts/gate-status.sh carry-over`.

## Tests

Owner decision 2026-11-27 (D-196, amending D-181 under
#690). Development checks that measure test volume or
duration record deviations for review.

1. **Say what each test protects.** Name the behaviour and the branch or boundary the test reaches. The gate reports the
   case count without a warning; the 10-case S / 25-case L budgets are reviewer guidance. Adding a case requires no
   baseline edit.
2. **Show that calculation tests can fail.** For pure calculation code in the Stryker scope, record the incremental
   `pnpm test:mutation` result for the touched code and show the new test can fail. Text-only repository assertions
   in that scope require a named safety contract. Mutation proof and safety-contract wording are advisory elsewhere.
3. **Give each rule one test home.** Give the shared function the exhaustive table and its callers a wiring case.
   Each table row reaches a distinct branch. Use injected clocks and timeouts for timing behaviour. Avoid a subprocess
   or database reset per row when exercising a pure check.
4. **Keep functional verification in the gate.** Lint, test assertions, isolation checks, and verification commands
   retain their verdicts. Case-count and timing reports are development evidence.
5. **Tie regressions to confirmed findings.** Add at most one targeted regression test per confirmed finding, tied to the ticket.
   The test-isolation analyser's evasion corpus stays frozen to patterns present in repository files.

Copy this per-test checklist into every worker brief and review prompt. The reviewer answers each line for every new test.

- [ ] The test was written red first or the one-line removal check is recorded. A test known to pass with the
  behaviour removed does not merge. For pure calculation code, record the Stryker result required by rule 2.
- [ ] Each table row reaches a distinct branch. Add a cross-product only when the code branches on the combination.
- [ ] A shared function has one exhaustive table and callers have one wiring case. An existing test that already
  fails for the same fault makes the new test a finding.
- [ ] Timing tests use injectable clocks and timeouts. A pure check requires no subprocess or database reset per row.

Related decisions, same date and owner approval. The ticket names D1/D3/D4 without schedules, so they are recorded here
at that level; the trade-offs are rationale, not approved wording.

- **D2, frozen evasion corpus.** The test-isolation analyser's evasion corpus is frozen; a finding counts only when an
  existing repository file shows it. Trade-off: a novel evasion technique is not covered until a real file uses it, in
  exchange for ending review-driven corpus growth.
- **D3, performance lane path-gating.** The performance lane keeps its path-gating as defined by the current procedure
  in [spec-driven-workflow.md](spec-driven-workflow.md) (configured triggers; always on `--full`, release/RC heads and
  nightly gates). Trade-off: a regression through a path outside the triggers is found later, at the next run that
  includes the lane.
- **D1/D4, path-selected tooling and release suites.** Tooling and release suites are selected by changed paths rather
  than run on every gate; the concrete triggers are set by the tickets that implement them. Trade-off: shorter gates
  against delayed detection of cross-path breakage.

## PR statistics record

Owner decision 2026-11-22 (D-182), after the recurring-corrections retrospective: every PR leaves one
machine-readable statistics row so time, review rounds, gate runs and tool or version effects can be
analysed later. Chosen option, verbatim answer: "1. Ok. Proceed." (own append-only JSONL file, written by
`wave records`; Apache DevLake and per-PR-body blocks were declined for now).

- **Where.** One JSON object per line in `logs/prstats/YYYY-MM.jsonl` (month of the merge or close), appended by
  `scripts/dev/wave/wave records` at merge or close; no other writer. Append-only: a correction is a new row with the
  same `pr` and a higher `rev`, and readers use the highest `rev`. Rows carry `schema` (currently `1`). Until the
  writer ships (ticket to be opened), the merge-review agent fills the same fields into its PR review comment;
  for a PR closed or abandoned without merge review, the orchestrator that closes it records them in the delivery log.
- **Rules.** Timestamps are UTC ISO 8601. Durations are whole seconds. A fact that is unknown is `null`, never
  guessed. Requested and effective model settings are separate fields; effective values come from runtime
  evidence only. No credentials, private paths or host names, only host labels from the owner's server list.
- **Fields (schema 1).**
  - `pr`, `rev`, `schema`, `ticket`, `size` (S or L), `branch`, `base`, `head` (full SHAs), `outcome` (merged, closed-unmerged,
    abandoned), `deployed` (bool), `rules_sha` (Git SHA of the policy files in force).
  - `t`: `opened`, `first_review_start`, `last_review_end`, `merged_or_closed`, plus `worker_seconds`.
  - `change`: `gate_tier`, `files`, `added`, `removed`, `migration` (bool), `decision` (bool), `touched_areas` (list).
  - `worker`: `model_requested`, `model_effective`, `effort_requested`, `effort_effective`, `speed_requested`,
    `speed_effective`, `harness`, `harness_version`, `seconds`.
  - `reviews[]`, one per run: `role` (pre-filter, primary, secondary, merge-review, re-check), `model_requested`,
    `model_effective`, `effort_requested`, `effort_effective`, `speed_requested`, `speed_effective`, `base`, `head`, `seconds`, `findings` (counts by
    `blocker`, `major`, `minor`, `nit`), `verdict`.
  - `triage`: counts by `fix`, `defer`, `not_relevant`, `disputed`; `fix_rounds`; `rechecks`.
  - `corrections[]`: `{tag, source, finding_ids}`, where `source` is `reviewer`, `gate`, `merge_check` or `owner` (review text
    is posted from the owner's account, so the author is not evidence of source). Tags come from the list in
    `docs/agents/pr-stats-tags.md` (created with the writer ticket); `other` is allowed.
  - `gates[]`, one per run: `head`, `tier`, `host` (label), `result`, `seconds`, `shards`, `flaky_retries`,
    `baseline_failure` (bool, an unrelated failure), `evidence` (repository-relative path).
  - `env`: `node`, `pnpm`, `docker`, `os`, `tools` (name and version, for example `gate.sh`, `wave`), `skills`
    (name and version or source SHA).
  - `incidents[]`: `{kind, note}` for rollback, probe failure, owner intervention, usage limit or lost completion.
- **Use.** Counts per correction tag by distinct PR drive the retrospectives; model, effort, tool and skill versions
  are the comparison dimensions. A dashboard reads the files directly; DevLake or OpenTelemetry naming can be revisited
  by a later decision. Limits: rows before the writer ships are not backfilled unless a ticket asks for it.

## Gate tuning

D-202 / [ADR-106](../adr/ADR-106-per-change-gate-and-nightly-net.md), amended by
D-203 / [ADR-107](../adr/ADR-107-adaptive-gate-runner.md). The Docker gate budgets
CPU and memory for each worker kind and uses a [host profile](../operations/GATE_HOST_PROFILE.md)
when present.
Full verification records completed unit-test durations, and the wrapper records step durations. Unit timings flag cases only when they
exceed both twice their baseline and the baseline plus three seconds. The wrapper writes `gate-timings.json` and the
unit lane writes `unit-timings.json` in the gate evidence. Keep the reference timings stable for comparisons.

The per-change gate runs a selected set. The complete run retains the full check set and covers
what selection leaves out.

The two-minute target applies to product changes, including Scope and editing changes.
Deploy-script changes run complete verification
before a served deploy, outside this target. Database-code and migration changes retain
their database tests and performance checks and took 226 s and 173 s on the Mac gate host.
The owner accepted that exception on 2026-12-01 with “Option 1: accept it, target is under 2 min for product changes”.

The change tier records lane durations and counts and always checks elapsed verification time
in the quality container against 120 seconds. A host role has separate timing references for
plain product, Scope and editing selections. The run must match the complete selection, worker
counts and scheduling before comparing lane budgets or measured times. The plain product
selection includes the image-packaging test, write protocol and both integrity groups. Runs with
unrecorded selections or worker profiles, and runs that retried with reduced workers, are checked
only against the elapsed target. Growth warnings require both more than 20 % and more than five
seconds above the recorded time. Timing advice does not change the gate result. See the
[refresh procedure](../operations/GATE_HOST_PROFILE.md#refresh-change-gate-lane-references).

On the reference host, the author addresses a total above 120 s, a matching lane above its
budget, or a matching lane's growth warning in the same PR. Move a test to path selection
or nightly with a recorded reason, or raise the lane budget within the total. Raising the
total requires the owner's decision. A diff that changes database code or migrations selects
recovery, so the exception applies to the whole run, including any product changes in that diff.

When the complete run finds a failure the change gate did not select, the fix updates selection
or records why it leaves selection as is. Repeat the parity check when the selection files change.

The Docker gate deadlines are 10 minutes for change and 60 minutes for full, including
setup and verification. An evidenced resource failure can use up to three downscales in
the same gate. When verification requires a fresh container, that attempt gets its own
verification window. Nightly retries once at minimum settings after the gate exhausts
its ladder and reports persistent resource errors under `gate-runner-error`. A sharded full gate excludes the peer device-lock queue. Its deadline is based on the slowest recorded full gate, 32 minutes
25 seconds, plus at least 20 minutes rounded up to the next quarter hour.
Timing evidence

F-14 records image differences and warns about file counts or optional list mismatches. It stops a deploy on
forbidden candidate contents or when it cannot verify the image. See the
[F-14 procedure](../11_OPERATIONS_BACKUP_AND_SECURITY.md#runtime-file-list-f-14).

## Linux gate VM concurrency (D-187)

D-142 limits each device to one full gate or isolated test environment. D-203
adapts worker concurrency inside that environment from the Docker resource budget.
Each sharded worker uses its own device's budget. The
#535 measurement
behind D-187 found that both simultaneous environments failed after about 10 minutes,
while one gate passed in 6m32s. Peak memory reached 96.4% and used all swap.
Use [host calibration](../operations/GATE_HOST_PROFILE.md#measure-a-device) on
different hardware to measure budgets for one gate.

## Proportional review (D-217)

Owner decision 2026-12-08 (D-217; accepted with one change, verbatim: "With this pragmatic review approach I would allow up to 5 review - fix rounds. I accept with this small change"), after the review-loop analysis of the 527 PRs merged from
2026-10-08: rounds that asked for changes rose from 5 to 103 a week once batch runs started, and single
PRs took 8 to 13 rounds, each closing one rarer variant of the same case (#985, #801, #804).

**Principle:** the ticket defines done. Reviewers find; a separate arbiter decides. A finding earns code
only when it describes a failure that real use can plausibly reach within the ticket's scope, and then
it earns the smallest change that removes that failure.

1. **Reviewers report, they do not block.** Every reviewer, of any model, and the merge agent post their
   result as `## Review findings` with `Reviewer verdict:` and, for each finding, the file and line, the
   concrete trigger, whether it occurs in real use, and the acceptance item it touches. They never post
   `## Review record`. If the merge agent has non-nit findings it posts them and does not push;
   the conductor starts an arbiter for that head, and on an APPROVED record a fresh merge agent runs `wave merge-check --push` without reviewing again.
2. **One arbiter per reviewed head.** After all reviewers of a head have posted, a fresh Opus agent
   (`claude-opus-5-5`, medium, Fast off), neither the worker, a reviewer nor the orchestrator, reads the
   ticket(s), their acceptance criteria, AGENTS.md invariants and every finding for that head. It does
   not review the code again: it opens only the lines a finding cites, to confirm the trigger is real.
   It posts the only `## Review record` for the head, which is what `wave merge-check` reads.
   Brief: [review-arbiter.md](../../.claude/skills/batch-run/briefs/review-arbiter.md).
3. **Labels.**
   - **FIX** (blocks the merge): a failure that real use can plausibly reach and that breaks an acceptance
     item of the ticket, or that silently loses or overwrites data, breaks a security or permission
     boundary, breaks an AGENTS.md invariant, or makes a gate report PASS for a failure.
   - **DEFER**: a real failure outside the ticket's scope or already present on `main`. It becomes a
     ticket only if real use can plausibly reach it; otherwise it is listed under `Accepted limits` in the
     record and the PR body.
   - **DROP**: theoretical, needs an actor who already has the access it would gain, fails closed with a
     clear message, cosmetic, or a style preference. One line of reason each.
4. **Rewritten fix list.** For each FIX the arbiter states the failure in one sentence, the acceptance
   item or invariant it breaks, and the smallest acceptable fix with one regression test. It forbids new
   abstractions, configuration, frameworks or test matrices the fix does not need. When several FIX items
   share one cause, it asks for one simple rule for that cause, or accepts the remaining variants as
   limits; never one patch per variant. The worker acts on this list only, never on raw findings.
5. **Re-checks and rounds.** A re-check reviews only the changed lines and whether each FIX is resolved.
   A new finding on unchanged code is DEFER unless it meets the FIX bar. After five fix rounds, only
   data-loss, security, invariant and false-PASS findings may still be FIX; everything else is DEFER and
   the PR merges.
6. **Unchanged:** reviewer selection and models, the gate, `wave merge-check`, the merge agent's
   fast-forward and the owner's approval boundaries.

## Batch runs (D-194)

Procedure, brief templates and retros: [batch-run skill](../../.claude/skills/batch-run/SKILL.md).

Owner decision 2026-11-25, after the post-pilot run that the owner called "complete chaos" (gates
blocking each other, load timeouts, PRs opened before review, the owner asked to run deploy
commands on other servers). Owner answers: "Go as planned (Recommended)" and "Do not run gates or
deploy from [the secondary agent server]."

- **One conductor.** A batch (an overnight or multi-ticket run) has exactly one orchestrator, on the
  fastest gate host, which owns ordering and merges. It keeps the batch in a
  state file outside Git (tickets, bundles, PRs, heads, gate results, reserved numbers, next
  actions) and works in short phase threads that resume from that file instead of one long thread.
- **Host roles (D-213).** Owner decision 2026-12-04, because the production host is needed for another
  project: the production host runs served deploys only (no workers, reviewers, isolated
  environments or gates). The fastest
  gate host runs the conductor and the gate queue; the gate-queue thread runs with full access so
  Docker can write its build state. Workers and reviewers run on the Mac gate host first and the
  secondary agent server second. The merge-deciding gate and the merge agent (`wave merge-check` needs
  Linux `flock`) stay on the fastest gate host.
- **Workers implement only.** One worker thread per ticket or bundle writes code and runs targeted
  pre-push checks. Workers never run `scripts/gate.sh`, never merge and never deploy.
- **Gate queue.** One gate-queue thread on the fastest gate host owns the batch's gate requests.
  Run one gate at a time per host and hold the host lock for gate runs, other heavy work and VM
  maintenance. The Linux container gate remains authoritative for merges. The Mac gate host may take
  independent implementation tasks (#842). The secondary agent server never runs gates or deploys.
- **One merge train.** PRs merge one at a time in the batch order: rebase once onto current `main`,
  gate (or carry over under D-163), fresh review agent fast-forward (ADR-081), then the next PR.
- **Draft until reviewed.** PRs open as drafts and are marked ready only after the review record
  exists for the head.
- **Bundles and deploy windows.** Small tickets share one gate, review and merge as an agreed bundle.
  Bundle merges through `wave train-step` require a complete pass on the final head.
  For served deploys, forced-full merges and release or release-candidate tags, verify
  `full PASS (complete)` on the exact revision or run the complete checks at that revision. A computed-full
  pull request may use an ordinary full pass.
  Deploys run at planned points of the batch from clean `main` on the production host, not after every merge;
  the conductor delegates them to a deploy executor on that host.
- **Before the start.** Triage, estimates, `Protected paths:` lines, migration and decision numbers
  and every owner approval are settled before the first worker starts, so no ticket waits on the
  owner overnight.

### Batch monitor (D-210)

Owner decision 2026-12-03, after a 25-minute stall in which a gate result waited with no listener.

- **Push, not poll.** When the batch monitor service runs, it pushes every actionable event to the
  conductor thread as one `EVENT …` line through T3 Code's outside-agent MCP endpoint, coalesced to
  at most one message per 2 minutes. The conductor
  acts on each such message and may end its turn while results are outstanding. It never polls,
  sleep-loops or schedules its own wake-ups.
- **No-polling rule.** The rule binds LLM agents. Deterministic non-LLM code (the batch monitor,
  heartbeat checks) may poll GitHub, T3 Code and health endpoints at bounded intervals.
- **Stall alarm.** An actionable event without a conductor reaction within 5 minutes, or a missed
  heartbeat of the monitor itself, alerts the owner through ntfy.
- **Boundaries.** The monitor reads batch state but never writes it. It never merges, deploys or
  starts agents in Phase 1. Its advisor (Anthropic API, capped per batch and per day) only writes
  status summaries and stall explanations.
