# ADR-077 — Streamlined V0 acceptance and multi-server verification

**Status:** Accepted by owner on 2026-11-07 (D-139, D-140); D-140 decision 1 amended by
D-142 on 2026-11-07 (see [Amendment](#amendment-d-142--per-device-worker-limit)). Amends how evidence is
collected for the V0 acceptance pack and the
[manual validation pack](../operations/pilot/v0-manual-validation.md), and the owner's global
gate-concurrency rule (2026-10-31). Acceptance sequencing changes: H-6 no longer waits
for the I-3 pilot exit decision. No criterion ID, product scope or permission boundary
changes; explicit owner release approval (H-6) and pilot authorization remain required.

## Context

After the D-137 redesign the remaining V0 acceptance work was estimated at 10–14 hours
of owner time plus a pilot period. Most of the manual scripts (S1.1–S4.4) check
behaviour an automated browser can observe exactly: values, messages, saved state and
history. The owner has little time and asked for the 20% of effort that yields 80% of
the result, moving to agents whatever they can test and verify accurately.

The owner is also adding one physical and two or three virtual Linux servers, identical
to `production-host`. The previous limit of two gate-running workers in total protected a
single shared host.

## Decision

### D-139 — Streamlined V0 acceptance

1. **Automated acceptance run (agent).** An agent runs a browser-automated equivalent
   of S1.1–S4.4 at 1920×1080 and 1280×720, plus the post-redesign retests (import
   footer, D-133, D-134, D-135, filters), in an isolated environment with synthetic
   `VAL-…` data only. Evidence per script: screenshots, observed values (for example
   50/54 h, 58/62.8 h, 48/52.8 h), exact messages and the About revision. Results go in
   a copy of the results CSV with `result` = **Pass (automated)**, Fail, Blocked or
   Skipped, never a plain human **Pass**. Gaps in existing browser tests are filled in
   the same task.
2. **Owner portion (about 1½–2 h).**
   - A guided walkthrough of about 45 minutes on the new UI (create and estimate an item, edit, baseline, compare, read
     the customer report) to judge clarity and usefulness, the part automation cannot
     establish. It supplies the human-observable sample for E-1–E-3.
   - A screenshot spot-check of about 15 minutes.
   - One decision batch of about 30 minutes: G-3/G-4 residuals, L-6 fields, L-7 clean-up, and B-4.
   - The H-6 decision.
3. **B-4.** In the decision batch the owner either supplies the original workbook
   (agent comparison per ADR-024) or accepts `PENDING_REFERENCE` as a stated V0
   limitation.
4. **Pilot after V0 acceptance.** E-6 and I-1–I-3 move to a pilot after V0 acceptance
   and are recorded as stated limitations under H-5, not met. The H-6 decision no longer
   waits for the I-3 pilot exit decision. Pilot authorization (L-1, L-2, L-4, L-14) and its
   gates are unchanged.
5. Earlier owner results (S1.1–S1.3, retests) stay as historical evidence. The skipped
   compact-laptop human repeat stays **Skipped — owner decision**.

### D-140 — Multi-server verification

1. *(Superseded by D-142 below.)* At most **three** agents run a full gate or isolated test environment at the same
   time, at most **one per server**. Reviewers and docs-only agents that run neither a gate nor an isolated test
   environment do not count.
2. One gate may be split into test shards (for example by width or session) running
   on any linked server, each in its own isolated Compose project. Shards are compute
   for one agent, not more agents.
3. Additional servers hold synthetic data only: no live database, backups, `.env`
   secrets or admin password hash. Copying live data to them is off-device storage and
   still needs owner approval.
4. Integration, commits, pushes and deploys stay serialized on `production-host`
   (the served checkout and Dell runtime per ADR-039). Workers on other servers never
   commit, push or deploy. Subscription allowance is shared
   across servers; more servers do not mean more allowance.

### Amendment D-142 — per-device worker limit

Accepted by owner on 2026-11-07. Replaces D-140 decision 1; decisions 2–4 are unchanged.

1. There is no fleet-wide cap. At most **one** agent runs a full gate or isolated test
   environment **per device** at a time, including nested workers. Reviewers and
   docs-only agents that run neither do not count.
2. Work is split across agents or devices only when all hold: the pieces are
   independent (separate files or modules, no ordering dependency); each is roughly
   20 minutes or more of work, so briefing, context reload, review and merge cost little
   relative to it; and results integrate one at a time on `main`, with the gate re-run
   after merging work that touched a shared area. A gate is sharded only when it runs
   longer than about 20 minutes. One feature, small fixes and tightly coupled work stay
   with one worker; devices being available is not a reason to delegate.
3. Subscription allowance is still shared across devices. The always-available devices
   are `production-host` and `second-build-host`; on-demand VMs and the request criteria are in
   the owner's global rules (`~/.claude/CLAUDE.md`, "Servers and compute resources").

## Consequences

- Owner time for V0 acceptance falls from about 10–14 h to about 1½–2 h.
- Automated passes prove that steps work as specified, not that people find them
  clear. The walkthrough is a sample, and E-6/I-1–I-3 stay open until the pilot. Both
  limits are stated in H-5 and the release package.
- The global rule in `~/.claude/CLAUDE.md` is updated together with this ADR; the prior
  file is kept for rollback. AGENTS.md permits several isolated Compose projects for one
  task when its gate is sharded.
- No application, schema, migration or deployment change. One independent Astra review
  applies to this documentation/instructions change.

Before running examples, replace angle-bracket placeholders with the installation values
kept in the private site record (available to the operator).
