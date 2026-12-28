---
name: batch-run
description: Plan, launch and close a ScopeDelta batch run (overnight or multi-ticket) under D-194 — one conductor, one gate-queue thread, implementation-only workers, one merge train. Use when the owner asks to plan or start an overnight run, a batch, or several tickets in parallel, or to resume or close one.
---

# Batch run

The rules are in [operating-policy.md "Batch runs (D-194)"](../../../docs/agents/operating-policy.md#batch-runs-d-194).
This skill is the procedure. When the two disagree, the policy wins; fix this skill.

## 1. Plan (planning thread, with the owner)

1. List what remains: open tickets in the active milestones, then `ready-for-agent` tickets elsewhere.
   Name each task's origin (milestone or ticket). Drop a ticket whose fix is already merged (search
   merged PRs for its number and title words). Never pad the list.
2. Group small tickets into bundles: same area, one gate, one review. Put the bundle that fixes
   gate or test reliability first.
3. Estimate each bundle with the calibration formula
   ([spec-driven-workflow.md "Calibration"](../../../docs/agents/spec-driven-workflow.md)), then add
   30–50 % to the batch total for integration.
4. Settle before the start, or leave the item out: triage and estimate comments, `Protected paths:`
   lines (check each ticket's likely paths against the protected prefixes in the
   [wave README](../../../scripts/dev/wave/README.md)), reserved migration and decision numbers, and every owner approval.
5. Ask the owner one question: go as planned (recommended) / smaller variant / stop. Show the plan as
   a table: bundle, tickets, estimate, order.

## 2. Launch

1. Resolve the host roles from D-194 / D-213 (conductor and gate queue on the fastest gate host; workers and
   reviewers on the Mac gate host, then the secondary agent server; the production host deploys only) and
   find their IDs in the linked environment configuration.
   On the conductor host, initialize the private batch plan with `wave state init --batch <batch>`
   and check it with `wave state show --batch <batch>`. Use [state.example.json](state.example.json)
   for the plan shape and the [wave README](../../../scripts/dev/wave/README.md#batch-state)
   for destinations and event fields. Use the [timeline fields](../../../scripts/dev/wave/README.md#batch-timeline)
   to record the owner's time zone, labels, stage estimates, and work that awaits their decision.
2. Launch the gate queue on the fastest gate host using `t3_thread_launch`, Sonnet 5.5 at low effort,
   and full access (auto mode let the sandbox deny Docker build-state writes). Fill in [briefs/gate-queue.md](briefs/gate-queue.md) for the launch message.
3. Launch the conductor on the fastest gate host using `t3_thread_launch`, Sonnet 5.5 at low effort,
   and full access. Fill in [briefs/conductor.md](briefs/conductor.md) with the batch order and the
   gate queue's environment and thread IDs.
4. Record both thread ids in the state file. Tell the owner the two links and the expected finish time.
   Run `wave timeline --batch <batch>` on the conductor host and show the HTML timeline to the owner.

The conductor uses [briefs/worker.md](briefs/worker.md) and [briefs/reviewer.md](briefs/reviewer.md)
for its children.

## 3. While it runs

- The planning thread does not steer details. It answers the owner and relays owner decisions with
  `t3_thread_send` to the conductor and, when needed, the gate queue.
- Ingest child, gate, watchdog and milestone events with `wave ingest <event-file|-> --batch <batch>`.
  When the owner asks for status, rerun `wave timeline --batch <batch>` and show the updated page.
  Use the same batch name across midnight.
- A gate pass opens review. After approval, run `wave state ready <bundle> --head <full-sha> --batch <batch>`
  before recording a merge. Follow the [conductor brief](briefs/conductor.md#rules) for the review and merge steps.
- Before each served deploy window, have the gate queue run `scripts/gate.sh --base <revision> --full` in an
  isolated worktree at the exact deploy revision or verify an existing direct or D-163 carried full pass with
  `scripts/dev/wave/wave full-pass <revision>`.

## 4. Close and tune (the run is not done without this)

1. Generate the current batch handoff with `wave state handoff --batch <batch>`. The conductor posts
   `Actual: … (estimate …)` on each closed ticket and sends the owner one summary.
2. Retro, max 10 lines, appended to [RETRO.md](RETRO.md): what blocked, what retried, what the owner
   had to do, actual vs estimate for the batch.
3. Change this skill or its briefs for each repeated problem, in one PR per run. A change to a rule
   in the policy section needs the owner's decision (at most weekly per topic).

## Owner reporting (every message to the owner)

Status (one line) · Needed from you (or "Nothing") · Progress (bundle table: done / running / left)
· Next. Plain words, no SHAs, logs or tool names. Questions: 2–3 options, first marked
(Recommended), one-line consequence each.
