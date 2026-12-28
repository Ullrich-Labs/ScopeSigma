# ADR-093 — Rework prevention rules from the post-V0 retrospective

**Status:** Accepted by the owner on 2026-11-16 (D-173; orchestration chat, after the
retrospective: "Yes, open the PR and stage the global section"). Rules-only change; no code,
schema or runtime change. Parts that need code or a large records edit are follow-up tickets
(see *Follow-up*).

## Context

On 2026-11-16 the orchestrator reviewed the history from the first commit (2026-08-27) to
`main` `d6db2a57`: 1,274 commits, the decision register (169 entries at that revision), 88 ADR files, the git log and
[ARCHITECTURE_DEEPENING_CANDIDATES.md](../planning/ARCHITECTURE_DEEPENING_CANDIDATES.md). It looked
for work that was done more than once. Eight patterns account for most of it:

| # | Pattern | Evidence |
|---|---|---|
| 1 | Product and account renames | The product was renamed ScopeDelta → ScopeΣ/ScopeSigma 2.5 months in, because the name was already in use (D-161). D-162 kept the internal identifiers; D-172 then renamed them too, as breaking release v0.4.0 with a one-time cutover. The GitHub account rename broke licence and INSTALL links (#66) and needed a snapshot guard (#177). The maker label changed twice (D-150, D-162). |
| 2 | Platform and tooling direction changes | Windows+macOS (D-037) → Windows only (D-063) → Dell Linux (D-079) → any Docker host (D-171). The GitLab move restructured `main` before the go decision (#56) and was then withdrawn (D-158/D-160). Paperclip dispatch was adopted and retired (D-070). |
| 3 | Features hardened, then retired or redesigned | The legacy workbook importer received robustness work (D-050, D-108, D-119, D-122, ADR-054) and was then retired (D-167). Multi-edit was approved, deferred and superseded (D-090). The drawer → docked pane redesign (D-137) amended 18 earlier decisions. |
| 4 | Process-rule churn | 56 of 169 decision entries (33 %) were amended, superseded, withdrawn or deferred at `d6db2a57` (rows `^\| D-` whose status column matches `amend\|supersed\|withdraw\|deferred`, case-insensitive). Model routing changed in D-083, D-095, D-136 and D-138; D-140 was superseded by D-142 the same day; image retention changed in D-118 and D-153. AGENTS.md restates many of these. |
| 5 | Records overhead and repository regrouping | 387 of 1,195 commits from 2026-10-30 to `d6db2a57` (about one third) are records-only (`git log --since=2026-10-30 d6db2a57`; subjects matching `^docs\((records\|handoff\|delivery)\)\|^docs: record`). `DEVELOPMENT_HANDOFF.md` reached 1,570 lines. `reports/` grew to 812 files before #43 moved them to `logs/`; docs (#1) and scripts (#44) were regrouped. |
| 6 | Number collisions between parallel branches | Migration 0020 was renumbered to 0021 (#111 after #155); calculator migration order was reconciled at merge (#110); D-167/ADR-089 became D-168/ADR-090 (#155). This change hit the same collision: it was drafted as D-172 while #255 took D-172. |
| 7 | Protocol drift in code | `setProjectHidden` re-implements the write protocol and has drifted (deepening candidate 3); stale-base handling is written three times; there are seven error mappers. |
| 8 | Private material in a repository that later goes public | D-101 (confidential archive in history), host-name sanitising, a public snapshot builder (#75, #251), and D-157's private operating record. |

What worked and stays: stable identity separate from display codes (D-005) made in-product
renames free; the single-source product name (#70) made the rebrand mechanical; the spec gate
(D-146), PRs with review-agent merge (D-147) and the tiered gate (D-148) reduced ad-hoc churn.

## Decision

1. **Durable decisions vs operating policy.** The decision register and ADRs record product,
   data, architecture, release and approval-boundary decisions. Operating policy covers how agents
   work: routing, review tiers, worker limits, retention counts, gate tuning and record formats.
   Each change to it is *replaced in place* in one file, `docs/agents/operating-policy.md`, with
   the date and the owner's words; Git keeps the history. A policy change still needs the owner's
   decision, but it gets a one-line register row that points to the file and no ADR. AGENTS.md
   links to the policy instead of restating it. Existing operating rules move there under a
   follow-up ticket; until then they stay where they are.
2. **Numbers are confirmed at merge.** A branch may use the next free D-, ADR- or migration
   number, but the merge-review agent checks it against current `main` before the fast-forward.
   If the number is taken, the branch is renumbered (and its migration regenerated) and the gate
   re-runs as required. "Free" means neither used on `main` nor listed as unused or reserved in
   the register's [numbering](../02_DECISION_REGISTER.md#numbering) note; those existing gaps and
   reservations stay as recorded and are never reused. A renumbered branch creates no new gap:
   its abandoned number was never on `main`.
3. **Handoff holds current state only.** `DEVELOPMENT_HANDOFF.md` keeps live/rollback, open
   tasks, running environments, blockers and approval boundaries. The target is about 200 lines.
   Finished task history goes to the monthly delivery log (D-157); deployments stay in
   `logs/deployments.jsonl`. Records for a task go in that task's PR wherever the procedure
   allows, not in separate records-only PRs.
4. **No literals for brand, account, host or private paths.** User-visible product names come
   from `src/shared/product-name.ts`. Repository owner/URL, host names and server paths come from
   configuration or documented placeholders. A gate check that fails on known former names,
   handles and host names is a follow-up ticket (it extends #177).
5. **One entry point per invariant protocol.** Project-scoped mutations go through
   `runProjectMutation` and baselines through the baseline service. New code must not
   re-implement the lock, replay, sequence or audit steps. Closing the existing bypasses and adding
   a test that detects new ones is a follow-up ticket (deepening candidate 3).
6. **Reversible first for platform and tooling moves.** A change of hosting, CI, forge,
   orchestration tool or release platform starts as a `prototype/<name>` branch or a parallel
   trial. `main` is not restructured for it until the owner's go decision is recorded.
7. **Real use before hardening.** A new import format, integration or editing mode first ships a
   thin version that is used on real data. A robustness ticket names the real use or failure that
   needs it. A feature with no confirmed need is deferred, not half-built.
8. **Policy change cool-off.** Operating policy (decision 1) changes at most once a week per
   topic, unless a defect or an owner instruction forces it. Several small adjustments are
   collected and decided together.

## Consequences

- The register grows mainly with durable decisions; policy history is read from Git
  (`git log -p docs/agents/operating-policy.md`).
- Merge review gains one check (number collision); collisions are fixed at merge instead of after
  `main` moves.
- The handoff becomes short enough to read at the start of every thread.
- Decisions 4 and 5 are binding for new code now. Existing violations remain until their
  follow-up tickets ship.
- The owner's global rules get a matching "New project start" section, staged separately for the
  owner to install (agents do not write their own global rules).

## Follow-up

Filed as `needs-triage` issues for the owner to prioritise (#266–#269):

- move existing operating policy from AGENTS.md, the register and ADR-076/077 into
  `docs/agents/operating-policy.md` (decision 1);
- trim `DEVELOPMENT_HANDOFF.md` to current state and move history to the delivery log
  (decision 3);
- a gate check for former names, account handles and host names (decision 4);
- close the write-protocol bypasses and add a bypass-detection test (decision 5).
