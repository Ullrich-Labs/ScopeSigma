# Wave orchestration tools

Run `scripts/dev/wave/wave --help` for the available commands. The gate, merge
and PR statistics commands use the Git checkout of the current directory. You can invoke
the script by absolute path from another checkout. The scripts require Python
3.9+ on Linux, Git, GitHub CLI for remote checks, and the usual isolated gate
environment. Use the repository's Node version for the carry-over link check
and the merge check's tier-none classification.

## Batch state

```sh
wave=scripts/dev/wave/wave
"$wave" state init --batch overnight-example --base <recorded-main-sha> --plan <plan.json>
"$wave" state show --batch overnight-example
"$wave" ingest event.json --batch overnight-example
"$wave" state ready A --head <full-sha> --batch overnight-example
"$wave" state handoff --batch overnight-example
```

The conductor keeps one private state file per batch under
`~/scopesigma-batch/<batch>/state.json`. For `ingest`, `state show`, `state ready`,
and `state handoff`, select a batch with `--batch` or `WAVE_BATCH`. Use the same
name throughout an overnight run. To select a file directly, use `--state-file` or
`WAVE_STATE_FILE`. Flags take precedence over their matching environment variables,
and a file takes precedence over a batch name. `state init` can also use the plan's
`batch` or today's UTC date. It uses the plan's base or local `origin/main` when
`--base` is omitted and refuses to overwrite an existing file. `state show` writes
the stored JSON unchanged. `state handoff` sanitizes the stored batch name for its
Markdown output and leaves the file intact.

The plan and state share the shape of the [batch example](../../../.claude/skills/batch-run/state.example.json).
Existing files can use free-form statuses, local host and thread keys, string
log entries, and additional fields. Ingest preserves existing log entries and
updates the affected parts of the state. Keep the state and event files outside Git.

| State fields | Contents |
|---|---|
| `batch`, `policy`, `base`, `started_at`, `updated_at` | Batch identity, policy reference, 40-character base SHA, UTC start and latest event timestamp. |
| `reserved`, `hosts`, `threads`, `owner` | Planning metadata, roles and owner notes. |
| `order[]` | Bundles in train order. Give each an `id`, issue numbers in `tickets`, and a `status`. Planning fields include `review`, `gate` and `est`. Runtime fields include `pr`, `head`, `gate_result`, `results`, `revision_event`, timing, `next_action`, and the interrupted stage and action in `stalled_from` and `stalled_action`. |
| `deploys[]` | Planned deployment windows by numeric `window`. An optional `bundles` list names the bundle IDs to mark deployed when the window completes. |
| `children`, `findings`, `triage`, `approvals` | Local records. `children` is keyed by child ID. The conductor records findings, triage and approvals from their own evidence. |
| `next`, `log[]` | First pending action in train order and an append-only decision log. New entries contain the event fingerprint, type, timestamp, tickets, decision, milestone and ignored flags. |
| `github`, `github_sync`, `github_errors[]` | GitHub destinations, delivery receipts and sanitized board or summary errors. |

### Batch timeline

```sh
scripts/dev/wave/wave timeline --batch overnight-example
scripts/dev/wave/wave timeline --state-file plan.json --output /tmp/timeline.html
```

Run on the host that holds the batch state. The command reads the state and
writes one offline HTML page, by default `timeline.html` beside the state.
Open the page in a browser or pass it to the owner's HTML viewer. The chart
uses the order of `order[]` for the merge queue and UTC for its axis.

| Plan fields | Contents |
|---|---|
| `started_at`, `timeline.start_at` | The recorded batch start. Set `timeline.start_at` for a plan without a recorded start or to anchor the planned bars to a different time. Use ISO 8601 with an offset. |
| `timeline.title`, `timeline.timezone`, `timeline.note` | Optional heading, owner time zone (IANA name such as `Europe/Zurich`), and note below the chart. Defaults are “Batch timeline”, UTC and no extra note. |
| `timeline.defaults` | Optional default durations for `build`, `merge` and `live`. Builds without an estimate have unknown duration. Review, checks and merge default to 1 hour. Go-live defaults to 45 minutes. |
| `order[]` | `label` defaults to the bundle ID. `worker` names who builds it. `tickets` provides the issue numbers. `build` overrides `est` and `merge` overrides its default. Both `start_after` and `merge_after` are offsets from the chart start and default to zero. The latter sets the earliest review and merge slot. |
| `deploys[]` | A deploy follows the named `bundles` when given. Otherwise `when` places it at the batch `start` or `end` (default). Optional `label`, `details` and `est` override the name, description and duration. |
| `owner[]` | Rows for after this batch with `label`, optional `tickets`, `starts_when` and `est`. Bundles with `status: "needs-owner"` also appear here. |

Write durations as hours (a number), with a unit (`45 min` or `1.25 h`),
or as ranges (`2–3 h`). The bars use range midpoints. The after-batch table
shows the range. Use `null` for unknown duration. A missing estimate can make
the next merge and a dependent deployment unknown, too.

Recorded bundle `started_at` and `finished_at` take precedence over forecasts.
When the state also has `build_finished_at` and `merge_started_at`, the chart
can show the individual measured stages. With only the start and finish it
shows the measured elapsed time and lists the unknown stage timings.
Deploys use `started_at` and the completion timestamp `at` when available.
A snapshot line shows when the chart was generated once there are recorded times.

### Ingesting events

`wave ingest <event-file|->` accepts one JSON object from a file or stdin. Use
`bundle` with its planned ID or `ticket` with an issue number. `at` is an ISO 8601
timestamp with a timezone. When omitted, wave records the time of ingestion.
`blocked`, `needs-owner`, and `gate-fail` require an `event_id` or `at`. Give each
occurrence a distinct ID or timestamp. Keep the original value on delivery retries.
For other events without an ID, wave uses the recognized fields to identify duplicates.

```json
{
  "type": "child-completed",
  "event_id": "worker-a-1",
  "bundle": "A",
  "child": "worker-a",
  "pr": 20,
  "head": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
}
```

| Event `type` | Additional inputs and effect |
|---|---|
| `child-completed` | Requires `child`. A worker completion with a known `pr` and `head` records the draft and uses any gate or review results already on file. A reviewer completion uses `role: "reviewer"` and asks the conductor to confirm the verdict and findings once review opens. |
| `child-failed` | Requires `child`. Records failure and asks whether to retry. A reviewer failure keeps review open. |
| `gate-pass`, `gate-fail` | Record `PASS` or `FAIL` for the event's head. A pass opens review once the draft PR is known and publication has not been reported as failed. A failure asks whether to retry or fix it. |
| `stall` | Records a watchdog stall and preserves the interrupted stage in `stalled_from`. Include `child` when known. |
| `merged`, `blocked`, `needs-owner` | Records the observed milestone for the selected bundle. |
| `deployed` | Select either one bundle (by `bundle` or `ticket`) or an entire planned numeric `window`. A bundle event updates that bundle. A window event updates all its listed merged bundles and records completion of the window. |

A gate pass moves the bundle to `review`. After the required review approvals,
run `wave state ready <bundle> --head <full-sha>`. It requires `review` status,
the tracked head, and a passing gate result tied to that head; for a
train-managed head it also requires the latest attempt for that head to have
ended in `merge-queued`. It records `ready`,
syncs through the same path as ingest, and prints the merge action in at most
1,000 characters. Repeating it while the bundle is ready retries pending sync
without recording a second decision. A refusal prints one line and leaves state
intact. Ingest records a merge only from `ready`. A premature merge produces a
decision for the conductor and leaves state and the board unchanged apart from
the decision log. Use a distinct event ID or timestamp when recording the
confirmed merge. A bundle deployment requires `merged`.

#### Result ordering

- `results` stores the latest worker, gate, and review receipt per head, with its
  result, occurrence time (`at`), event fingerprint, and any supplied event ID.
  The newest occurrence wins within each role and head. A failure wins equal-time
  ties, then the fingerprint breaks any remaining tie. The decision log retains
  every distinct event.
- A worker completion selects the draft. `revision_event` records when that draft
  was selected so an older completion for another head cannot replace it. A
  same-draft receipt does not move that clock. Gate and review results for other
  heads, or for a stage that has yet to open, stay on file. The matching worker
  completion and gate pass apply them as their stages open. A newer gate failure
  supersedes a pass and requires the gate to be resolved before review can proceed.
- A stall preserves the interrupted stage. A named child stays on the inspection
  list until its result arrives or the bundle moves to another draft. A result
  can resolve a stall even if it occurred before the watchdog report. A watchdog
  report older than the bundle's latest update is ignored. After resolving a
  `blocked` or `needs-owner` decision, restore the active stage before submitting
  a new result, or record a worker completion to re-enter the draft flow.

For all milestone events (`merged`, `deployed`, `blocked`, and `needs-owner`),
any supplied `pr` or `head` must match every affected bundle. A mismatch is
recorded as ignored in the decision log with the supplied PR or head. Ingest asks
the conductor to confirm the milestone and leaves the current train and GitHub
Project unchanged.

A gate summary with `result: "PASS"` or `"FAIL"` can be ingested directly. Its
`head` must identify exactly one bundle when no selector is supplied. For a failed
or refused summary, add an `event_id` or `at` if absent. Supply a `bundle` or
`ticket` for a preflight `REFUSED` summary that has no head.

Successful ingest prints up to 1,000 characters, including its final newline.
It reports what was recorded, a pending result, or why the event was ignored.
Only a replay of an already recorded event prints `none`. Replaying a rejected
event repeats its decision. Log fields and command or test output are discarded.
The conductor dispatches the recorded actions under the batch policy.

#### Limitations

- State written by a pre-release build can have a projected `gate_result` and
  no per-head receipt for it. Ingest cannot recover its ordering from the old
  format, so the first incoming result for that head can replace it regardless
  of its occurrence time.
- Use the source event's `at` for results that may arrive out of order. If it is
  omitted, wave uses delivery time. A raw gate summary for an untracked head
  needs a bundle or ticket selector. Headless results use the current draft
  context when available.
- The receipt is a latest outcome per role and head. It does not track concurrent
  attempts separately or prove multiple reviewer approvals. The conductor checks
  the required reviews before recording `ready`. When the same SHA is reused
  across PRs, supply the PR and a fresh result for the new draft.
- Merge and deployment still require their recorded predecessor stages. The
  conductor reconciles milestones delivered before their prerequisites.

### GitHub Project and milestones

To sync a GitHub Projects v2 board and a batch or milestone issue, add `github`
to the private plan. Omit the block for local-only ingest. The project owner's login
defaults to the repository owner. Set `owner` when the board belongs to another
account or organization.

```json
{
  "github": {"repo": "example/repo", "project": 7, "summary_issue": 99}
}
```

Create seven text fields in the board and add them to its view. Name them
`Wave Status`, `Wave PR`, `Wave Head`, `Wave Gate`, `Wave Estimate`, `Wave Actual`
and `Wave ETA`. Use a `gh` session for GitHub.com with write access to the project
and issue comments. The CLI needs Projects write access (`project` for classic tokens)
and support for `gh api --paginate --slurp`.

Ingest adds or updates each issue item using values derived from the planned
bundle. Give `est` and `actual` as hours or as a value or range with a unit
(`2–3 h`, `30 min`). Optional `estimates` and `actuals` objects keyed by issue
number override the shared bundle values. Ingest records the start the first time
a bundle leaves `todo`. Actual is measured through that bundle's latest update and
freezes on merge. Legacy active rows can fall back to the batch start. ETA adds the
estimated remaining hours to the bundle's latest update. Queued work uses the plan's
start time and zero elapsed hours. Blocked, owner-dependent and completed work shows
no ETA. Board sync sends only ticket fields whose displayed values changed.

Ingest posts one issue comment when a milestone is recorded. If GitHub is
unavailable, both `ingest` and `state ready` keep the local record and log the
error. They retry pending updates on replay or on the next applied event. The
board keeps a receipt per confirmed field write and retries failed or unconfirmed
fields against the latest state. A marker in each milestone comment prevents a
second post if the server accepted the first and its response was lost. Routine
events create no comments of their own. If project items or fields are recreated,
remove the `github_sync.board` receipt from state before replaying an event to
rewrite the board.

## Gate

From a clean linked task worktree initialized with
[`isolated-dev-env.sh`](../../isolated-dev-env.sh):

```sh
scripts/dev/wave/wave gate-run --base <recorded-task-base>
```

The one-minute load average must be below half the available CPU count before
and after obtaining the gate lock. The default lock is
`$HOME/tmp/scopesigma-gate.lock` with a two-hour wait. Rebase conflicts stop the
command and leave Git's rebase in progress for manual resolution or abort.
Git's recorded conflict resolutions are disabled. The script does not push
the rebased branch.

Progress goes to stderr. Stdout contains one JSON summary. `verifySeconds` is
the verification manifest's elapsed time, and `laneSeconds` measures the span
from the first command start to the last finish per lane. Missing timing
evidence yields null or an empty map. `failingCommands` names failed commands
and steps, while `failingTests` contains test names available in the lane logs.
The evidence directory under `reports/private/gate/` keeps the full logs. The
status publisher verifies the evidence directory is inside the worktree.
Legacy status descriptions use a worktree-relative evidence path. A change
PASS description includes the elapsed seconds, unit case count, browser test
count and the first 12 characters of the gate base. A growth warning can
follow when it fits in GitHub's 140-character limit. The local JSON summary
can include an absolute evidence path. In `gate-status.json`, `base` and
`head` are the original gate inputs when available and `sha` is the status
target, which can differ from `head` after carry-over.
If a rebase produced a locally gated SHA that GitHub did not know yet, push
the branch and retry the status using
`scripts/gate-status.sh from-record <evidence-dir>` when `statusPosted` is false.

For an already prepared and pushed records-only head of the same PR, run from
the clean task worktree at that head:

```sh
scripts/dev/wave/wave gate-run --carry-over <passed-evidence-dir>
```

This mode checks document links and calls
[`gate-status.sh`](../../gate-status.sh) to validate and post D-163 carry-over.
Use the summary's gated and target SHAs, records paths and evidence directory
for the PR evidence. The main gate and carry-over modes share the existing
status publisher.

## Merge train

From the initialized linked task worktree, run the train for the next bundle
whose PR and pushed head are already in batch state.

```sh
scripts/dev/wave/wave train-step A --batch overnight-example --attempt gate-1
```

The train uses the stored batch base. It runs the full gate after rebasing onto
current `origin/main`. On a pass it publishes the exact gated SHA to the PR's
task branch with a lease against the tracked SHA, confirms or retries the gate
status through `gate-status.sh from-record`, and records the result. It then
runs the read-only merge checks. Pass `--ticket <number>` for each issue
granting a protected-path exception on the PR.

For a draft PR, the mechanical checks run and batch state queues review of
the gated SHA. Once the exact head is reviewed and the PR is ready for review
on GitHub, run the same train step again. It uses the recorded gate and reruns
the merge checks, including the review checks. A complete pass records
`ready` and `merge-queued` for the batch runner to hand off to the fresh
merge reviewer; the runner starts a merge only when the latest attempt for
the tracked head ended in `merge-queued`. That reviewer performs the fast-forward from the primary
checkout using `merge-check --push --sha <full-reviewed-sha>` under ADR-081
and D-176. The batch runner then ingests the confirmed merge. The train step
only pushes task branches.

Success and completed-attempt replays leave stdout empty. A failed gate,
stopped rebase or merge-check refusal emits one JSON line on stdout, including
the attempt, head, failing commands and available test names, up to 1,000
characters including the newline. A push or status publication failure
also stops the merge checks and reports a refusal. The private batch state
keeps the same wake under `order[].train[<attempt>].wake` for recovery if the
process stops before delivery. Progress and full logs stay out of this event.
A failure after a rebase stays with the attempt and its tested SHA, preserving
the tracked draft's gate result. If ingest changes or blocks the draft during
the gate, the wake remains on the attempt.

#### Which commit a failure is recorded against

A failed attempt always keeps its wake on the attempt. It changes the tracked
draft's gate result only in these cases:

| Failure | Recorded on | Condition | Result |
|---|---|---|---|
| Gate stage (red gate, missing or unreadable gate record, or a refusal inside the gate run: host load, gate lock, fetch, base not an ancestor) | The gated SHA, after any rebase | That SHA equals the tracked head | `FAIL` with the parsed evidence, `REFUSED` without it |
| Rebase conflict | The local SHA before the rebase | That SHA equals the tracked head | `REFUSED` |
| Merge-check refusal (push, status publication, merge checks) | Nothing | Tracked draft is `ready` | The tracked gate result is untouched; the bundle moves back to `review` and clears `"Merge the approved PR"` |
| Draft changed during the attempt | Nothing | — | The tracked gate result and status are untouched |

So a same-head `--regate` whose gate record is missing or truncated moves a
`ready` bundle to `gate-failed`; starting a new attempt or hitting a
merge-check refusal on a `ready` bundle clears `"Merge the approved PR"` and
moves it back to `review` until the latest attempt finishes with `ready` and
`merge-queued` saved together. The wake and the pending draft
failure are saved together, so a replay of the latest attempt completes the
failure record if the process stopped in between. Replaying an older
interrupted attempt after a newer attempt on the same head is ignored so the
newest attempt wins.

Refusals before the attempt starts (for example a superseded attempt ID, a
dirty worktree or a checkout that matches no recorded head) exit on stderr with
no wake JSON and leave batch state unchanged.

Reuse an attempt ID for replays and while waiting for review. Replaying a
`review-queued` attempt resumes it without `--regate`. If a `ready` PR returns
to draft, the train records `review-queued` and moves the bundle back to review. Use a new ID
after resolving a wake. A retry reuses the passing evidence when the
tracked PR and local gated SHA still match. Use `--regate` with a new ID when
current main or a newer gate result makes that pass stale. The train remembers
a verified branch push separately from passing evidence, so a fresh gate can
resume from that head if status publication stopped the previous attempt.

A conflict leaves Git's rebase in progress. Resolve or abort it before retrying. If the
resolution produces a new draft SHA, push it and record the updated draft
through `ingest` before retrying. The train records the local SHA immediately
after a successful rebase. A missing or unreadable gate record leaves that
SHA available for a fresh gate, with no reusable result from the failed attempt.

The train serializes steps sharing one batch state file. Use a single
batch runner and read its recorded queue actions to dispatch review and
merge. Keep retries in the same worktree so the recorded evidence is
available.

## Merge

```sh
scripts/dev/wave/wave merge-check <pr-number>
scripts/dev/wave/wave merge-check <pr-number> --push --sha <full-reviewed-sha>
```

The first form checks the PR without pushing. The second runs from the clean
primary checkout on `main`, where the separate merge reviewer holds the
`$HOME/tmp/scopesigma-ship.lock` across the operation. It stops at the first
failed condition. Before pushing the pinned SHA, it rechecks the remote main,
review decisions, gate statuses, and PR head. After the push, it waits up to
30 seconds for GitHub to confirm the merge, then verifies that `origin/main`
matches the pinned SHA. It deletes the source branch with a lease against
the reviewed SHA. A branch already deleted by GitHub counts as success.
A failure after the local fast-forward leaves the local revision available for
inspection.

A protected path needs an explicit `Protected paths: README.md, docs/releases/`
line in the ready ticket body or a trusted scope comment. List actual paths
or one of the protected directory prefixes. The default ticket comes from a
`task/<number>-…` branch. For a bundle, pass `--ticket <number>` for each ticket
granting an exception and name those issues in the PR body.

Number checks refuse only an added ADR or migration file whose number is already
on main; an existing ADR may be amended, but an existing migration file must stay
unchanged and present, and existing decision-register rows must stay unchanged.

The latest trusted `## Review record` PR comment for the exact head must
include `Reviewed head: ` followed by the full SHA in backticks, and a line
`Merge verdict: APPROVED`. Resolve inline review threads on GitHub or record
acceptance in that comment with `Accepted thread: <thread-id> <reason>` on one
line per thread. The reviewer applies the ADR-081 Standards and Spec review
and verifies dispositions before recording the verdict. A reviewer's latest
submitted decision blocks the merge if it requests changes or is dismissed.

The required gate tier comes from the committed PR diff, using the classifier
and map on pinned main. The latest `scopesigma/gate` status on the exact PR head
must be successful. A full PASS also satisfies a change requirement. A change
PASS must identify the pinned main commit as its gate base. Re-run the gate
from current main if the base differs or cannot be resolved uniquely. Only a
tier-none diff accepts a tier-none status. Local or remote release and release-candidate tags
and `merge-check --full` require `full PASS (complete)`. A computed-full PR accepts an ordinary full pass.

For D-163, Wave verifies a matching direct pass on the gated ancestor and
rechecks the records-only diff using the shared helper. Carry-over preserves
the source's tier and a change pass keeps its original base. Rebases that
replace the gated ancestor need a fresh pass in Wave.

To check the complete-run requirement without a PR or a gate run:

```sh
scripts/dev/wave/wave full-pass <full-sha>
```

The query uses the repository's GitHub `origin` and checks the latest status
on the supplied SHA, including any D-163 evidence. It exits `0` for a verified
`full PASS (complete)`, `1` for a missing or insufficient pass or a lookup or verification
error, `2` for invalid CLI usage, and `3` for a confirmed `full FAIL (complete)`.
On exit `3`, stdout identifies the GitHub repository for the deploy reporter.
Refusals and lookup errors go to stderr.

Once the required checks pass, `merge-check` reads the handoff from the PR
head. The `Next free` line lists the SQL migration, decision and ADR numbers
in that order, separated by commas. Parenthetical notes and the explanation
after a semicolon are ignored. Each number is compared with the highest
number of its kind plus one. A missing or malformed line produces one
warning. The header date is compared with the head's Git committer date.

The command also warns about commit SHAs outside the head's ancestry in
handoff entries edited by the PR. A line such as
`Rebase mapping: <old-sha> → <new-sha>` in the same entry suppresses warnings
for the old commit. Short and full SHAs match when Git can resolve them to
the same commit. The replacement SHA is checked against the head's ancestry.
Live revision and wording are not checked.

Each check runs independently. Warnings are written to stderr when available
and leave the merge result, exit status and stdout unchanged.

## Generate records and triage findings

```sh
scripts/dev/wave/wave records record.json --format delivery
scripts/dev/wave/wave records record.json --format review
scripts/dev/wave/wave triage-table findings.json
```

`records` prints both sections by default. Edit the prose and post the review
section as a PR comment only after review. This example uses placeholder SHAs.

```json
{
  "date": "2026-11-18",
  "title": "Orchestration trial",
  "ticket": 384,
  "branch": "task/384-orchestration-scripts",
  "base": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "heads": {
    "reviewed": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  },
  "reviewers": [
    {"name": "Reviewer", "role": "Pre-filter", "model": "gpt-6.2-sol", "effort": "high"}
  ],
  "findings": [
    {"id": "F1", "reviewer": "Reviewer", "label": "FOLD", "reason": "Tightened the test assertion"}
  ],
  "gates": [
    {"head": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "tier": "full", "result": "PASS", "evidenceDir": "reports/private/gate/example"}
  ],
  "mergeApproved": false
}
```

Set `mergeApproved` only when the merge reviewer approves the exact head.
Findings use the trial rubric's `FIX`, `FOLD`, `DEFER` or `NOT-RELEVANT` labels.

### Append PR statistics

At merge or close, fill in the PR's [D-182 statistics](../../../docs/agents/operating-policy.md#pr-statistics-record)
and run the writer from the checkout where the row should be recorded.

```sh
scripts/dev/wave/wave records stats.json --format prstats
scripts/dev/wave/wave records corrected-stats.json --format prstats --correct
```

The writer prints the repository-relative destination, `logs/prstats/YYYY-MM.jsonl`,
using the month of `t.merged_or_closed` in UTC. It validates each row against
the [schema](../../../config/prstats.schema.json), including the
[correction tags](../../../docs/agents/pr-stats-tags.md). It supplies `schema: 1`
and assigns `rev: 1` for the first row. Leave `rev` out of the input and supply
the complete set of facts for a correction.
`--correct` requires an earlier row and increments the highest revision for that
PR across all months. Readers use the highest revision for each PR across the
files. Submitting the current row again succeeds without appending it.

Include the fields below. Use `null` for unknown facts and `[]` for lists known
to be empty. A PR number, terminal outcome and UTC merge or close timestamp are
required to record the event. Use full Git SHAs, whole seconds, the owner's host
labels and repository-relative evidence paths. Supply effective model settings
from runtime evidence and omit credentials, private paths and hostnames from
the input. The `tools` and `skills` objects map names to versions or, for skills,
source SHAs. The schema lists the fields for each review, correction, gate and
incident.

```json
{
  "pr": 42, "ticket": 41, "size": "S", "branch": "task/41-example",
  "base": null, "head": null, "outcome": "merged", "deployed": false, "rules_sha": null,
  "t": {
    "opened": null, "first_review_start": null, "last_review_end": null,
    "merged_or_closed": "2026-11-22T17:00:00Z", "worker_seconds": null
  },
  "change": {
    "gate_tier": null, "files": null, "added": null, "removed": null,
    "migration": false, "decision": false, "touched_areas": ["tooling"]
  },
  "worker": {
    "model_requested": null, "model_effective": null, "effort_requested": null,
    "effort_effective": null, "speed_requested": null, "speed_effective": null,
    "harness": null, "harness_version": null, "seconds": null
  },
  "reviews": null,
  "triage": {
    "fix": null, "defer": null, "not_relevant": null, "disputed": null,
    "fix_rounds": null, "rechecks": null
  },
  "corrections": [],
  "gates": null,
  "env": {"node": null, "pnpm": null, "docker": null, "os": null, "tools": null, "skills": null},
  "incidents": []
}
```

### Triage findings

`triage-table` groups intersecting line ranges for the same file. It preserves
the IDs, severities, reviewers and distinct summaries in each group. Fill in
the Label and Reason for each named finding ID using the rubric. Findings use this JSON shape:

```json
[
  {"id": "F1", "severity": "LOW", "file:line": "scripts/example.sh:12-15", "summary": "Tighten the assertion", "reviewer": "Reviewer"}
]
```

For local testing, set `WAVE_GATE_LOCK` and `WAVE_SHIP_LOCK` to temporary paths.
`WAVE_MAX_LOAD` overrides the default load threshold. Run the offline tests
directly with `python3 -B -m unittest discover -s scripts/dev/wave -v`.
The Vitest wrapper also runs them in the serial partition of the unit lane.
