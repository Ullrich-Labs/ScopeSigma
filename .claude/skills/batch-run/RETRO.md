# Batch run retros

Max 10 lines per run. Newest first. Each repeated problem becomes a change to SKILL.md or a brief.

## 2026-12-10 day run

- Three parallel tickets and one follow-up. Estimates → actual hours: #1052 1–2 → ≈4, #1058 2.5–4 → ≈4, #1059 2–3 → ≈3.5, #1044 3–4 → ≈3.
- A 10-minute shell `timeout` caused two false change-gate failures. Run `gate.sh` directly in the background with the Bash tool timeout set to `7200000` ms.
- The secondary agent server hit the gate's own deadline in the unit lane. The same change gate passed in about 3 min on the primary gate host. Use the primary gate host.
- #1058 took three full-gate rounds and #1059 took two. Brief workers on the diagnostics route catalogue, unit test groups, tiers and selection counts, recovery runbook migration count and accessibility tab order. The company-logo focus test (`tests/e2e/project-admin.spec.ts:293`) flaked once under load and passed on one rerun.
- Rebases repeatedly conflicted on the generated PM manual PDF. Take `main`'s PDF and regenerate after the last rebase, or assign regeneration to the last PR that touches the manual.
- `wave merge-check` refused #1058 until the owner authorized the protected package and lockfile paths. Ask at design time for dependency approval. Owner time during the run was one approval question about image libraries.
- The owner dropped the Excel logo and added #1059 and #1044 during the run.
- `task-cleanup.sh` could not clean the detached gate worktrees on the primary gate host. Gate evidence folders were removed without an archive.

## batch-2026-12-05

- Merged 4 PRs (7 tickets) in about 2 h 40 min of run time (14:12Z–16:51Z), one deploy as `1bcd12b2`, probes green, no rollback. Actual vs estimate: gate bundle #977–#980 about 2 h vs 8–12; #981 0.3 h vs 0.5–1; #976 0.6 h vs 2–3; #974 0.5 h vs 1–2 (work time; the train added the waiting).
- The gate bundle took 7 review rounds on one regex-style scan detector, each round one more shell or Python spelling. It converged when the brief demanded one table-driven fix for the whole class and told reviewers to block only on realistic gaps and list exotic variants. Say that from round 2.
- Every head change wasted a running 10-minute gate. Hold the gate until the reviewers have approved the head, or run it alongside only when approval is likely; a queued CANCEL does not stop a busy queue, a steer does not either while it waits in a foreground command.
- Reviewers must post a plain PR comment (`gh pr comment`), not a PR review; merge-check ignored a review once. Put that in every reviewer brief.
- A new full gate caught a unit test the worker could not run on its arm64 host (platform plan list). Brief workers on non-x64 hosts to run the planner tests with a simulated x64 platform.
- A browser-test slot was blocked on both worker hosts by another project's environment; the acceptance pack for #974 stayed unrun. Check for a free slot before starting a bundle that needs browser checks.
- The gate queue suggested a handover after 8 requests; a fresh queue came up in minutes.

## overnight-2026-12-04, bundle O (#936)

- 1 PR (#973) for #936, merged and deployed as `4787608e` (no migration, probes green, no rollback) in about 1 h 20 min from worker start (20:00Z) to deploy end, after the owner approved the Neon-drafted, Opus-reviewed before/after table.
- What worked: draft table first, owner approval, then one Sol worker applying 558 rows; Opus caught stale quotes in the operator test script before the gate.
- What cost time: the new gate queue wrapped the gate in a 10-minute timeout and killed it; one stale e2e assertion after a text change; the merge agent ran on the Mac where `wave merge-check` lacks `flock`; the PR was still a draft at merge time.
- Put into briefs: gate queue never wraps the gate in a short timeout; merge agents run on the fastest gate host (Linux); the conductor marks the PR ready before dispatching the merge agent; text rewrites grep every e2e spec for old strings before pushing.
- Host roles changed (D-213): production host deploys only; conductor, gate queue (full access) and merge agents on the fastest gate host; workers and reviewers on the Mac gate host, then the secondary agent server.
- Owner action needed: check Excel desktop and web recalculation (#969); triage #974.

## overnight-2026-12-04, bundles N and O (#965, #967, #969, #936)

- N: 1 PR (#970) for 3 tickets, merged and deployed as `fc8bf0d3` (no migration, probes green, no rollback) in about 1 h 45 min from worker start (17:22Z) to deploy end; estimate 8-14 h. O: draft table only (Neon high, Opus high), posted on #936 for owner approval.
- What worked: one Sol worker for three related tickets; Astra asked for an Opus second review on the allocation editor and Opus found no blocker; the overflow gate on the production host kept the train moving while the gate host was unreachable.
- What cost time: one failed full gate on stale browser expectations after a heading change (user-guide walkthrough, narrow layout); the first overflow gate launch collided with a duplicate and posted a spurious early FAIL status.
- Put into worker briefs next time: a changed editor heading or column needs the user-guide and narrow-layout e2e specs run before pushing; overflow gate children must check that no other gate.sh runs for the worktree.
- Owner action needed: approve the #936 table; check Excel desktop and web recalculation (#969).

## overnight-2026-12-04 (#935, #865, #955, #934)

- Merged 3 PRs (#956, #958, #957) for 4 tickets and deployed once as `6e9214fa` (migration 0034, probes green, no rollback) in 2 h 56 min from batch start (23:24Z) to deploy end; summed estimates 10-18 h. Actual from worker start (h, approx.): #935/#865 1.0, #955 1.4, #934 2.8 (estimates 2-4, 2-4, 6-10).
- What worked: three workers on three hosts (Sol on the Mac and secondary agent server, Opus on the production host); K merged with no rebase; Astra and Opus both approved M's final head; the "run the whole DB suite" instruction after M's second failure.
- What cost time: five failed full gates, all stale-test bookkeeping from the bundle's own changes (L: lane-budget fingerprints after two new test files; M: five grid column-count e2e, then two legacy-upgrade integration fixtures). The gate queue ran K's first request as the change tier (4 min) although the brief said full; a low-disk infra failure on the gate host (7.59 GiB) cost one rerun. Opus review of K reported low effort although medium was set. The Opus review of L was code-only (production host busy, no-run window).
- Put into worker briefs next time: new test files need lane-budget fingerprints refreshed; a new grid column needs the column-count and accessibility e2e specs run; fixtures that replay old migrations must be schema-version-aware; run the full DB suite before the first gate. State `--full` in every gate request.
- Owner action needed: confirm the milestone rule for the Staffing timeline (see handoff).

## staffing-2026-12-03 (#949, #950, #933)

- Merged 3 PRs (#951, #953, #952) for tickets #949, #950, #933 in about 1 h 20 min after the batch start (19:08Z), one deploy as `2087954b`, probes green, no rollback; summed estimates 10-16 h. Actual from worker start (h, approx.): #949 0.6, #950 1.2, #933 1.4 (estimates 3-5, 2-3, 5-8).
- What worked: three Sol workers in parallel on three VMs; #950 stacked on the merged #949 head so it needed no rebase; both merge agents and Astra caught real defects (header-only Excel table, month-boundary default and last axis tick).
- What cost time: a mistyped SHA in the first gate request (stale reply, 1 min); Astra's second review did not post its record, so merge-check refused once; a superseded gate on the old head kept the queue busy for about 11 min; the queue cannot cancel a running gate.
- Owner action needed: none.

## overnight-2026-12-03 (#923)

- Shipped A–G in 7 h 16 min from batch start to the combined deploy, against about 28 h planned elapsed (39–61 h serial bundle estimates before integration). All seven PRs merged and the complete gate passed on the deployed revision. See deployment and review evidence.
- Workers — A, E and the first F worker used Claude Opus 5.5 medium. B and both D attempts used GPT-6.2 Sol high at standard speed (D restarted after a GitHub login failure). F restarted on Opus 5.5 medium via OpenCode/GitHub Copilot. C and G used Gemini 4 Neon high via OpenCode/GitHub Copilot.
- Reviews — A began with Claude Opus 5.5 medium. Later Opus reviews across A–G and the merge agents used Opus 5.5 medium via OpenCode/GitHub Copilot. D, E and F also had Gemini 4 Neon high via Antigravity. The deploy executor used GPT-6.2 Sol high, Fast (priority).
- Most gate retries came from stale test metadata or assertions. Before pushing, check selection triggers, lane fingerprints, recovery migration counts, standalone trace coverage, and browser expectations for changed text and numbers.
- Merge checks rejected review records with bullets or trailing text on the SHA line. Use `## Review record` first, put `Reviewed head: \`<full SHA>\`` on its own line, and add the plain `Merge verdict: APPROVED` line for approvals.
- Migrations 0032/0033 made the old app unsafe as an automatic rollback target. On a migrated copy, an old-app edit cleared the department and backup download failed. The owner approved the recorded script with foreground monitoring and chose fix-forward if probes failed. The deploy passed without rollback.

## owner-test-fixes-2026-11-30

- Merged 6 PRs (13 tickets addressed, 12 closed): three by 18:34Z, D after an owner-approved final full gate, then two follow-up PRs (#839; #844–#847) overnight; three deploys (`816f2fc7`, `86489772`, `42a5b96a`), probes green, no rollback.
- Actual from worker start vs estimate (h): #826 0.8 (1–2); #824, #825, #827 3.3 (3–5); #823, #828 4.1 (2–4). #829, #830 about 7 h elapsed incl. three failed gates (2–5).
- What worked: four workers in parallel on unit-level checks only, rebased one at a time in train order; fresh merge agents (each found only follow-ups); delta reviews for fix heads instead of full ones; the focused diagnosis child that showed the failing test passes on main and the PR head.
- What cost time: the full gate takes 35–40 min on the production host, so the eleven gate attempts (A 1, B 3, C 1, D 6 including one aborted, one fast-tier and the final passing run) cost about an hour each with review in parallel; a new test file must be listed in `config/unit-test-groups.json` (two bundles hit it) and a new toolbar control must fit 1280 px (specs measure it): put both in the worker brief. The owner stopped the first gate queue during gate D; the queue moved to the gate host and D restarted.
- `wave merge-check` refuses a fast PASS; the gate queue picks the fast tier for a diff touching only client files. State `--full` in the gate request for every bundle head.
- Overnight follow-ups: tickets for review follow-ups were filed and bundled within about 2 h; the waterfall review needed three rounds until the worker built one generic rule with a property test (tell the worker so from round one). Gates on the faster host took 8–9 min; the release gate of another thread queued ahead once.
- The 3,000-item phase editor test (`editing.spec.ts:731`) still fails gates under load on the gate host (#811 item 8). Decide whether to give it a larger measured budget before the next batch.

## bugfix-2026-11-29

- Merged 4 tickets (4 stacked bundles) in about 1.7 h and deployed once; summed estimates 5.5–9.5 h. Owner time 0 min.
- Nothing blocked, but main moved once (a docs-only decision PR from another thread): every stacked bundle was rebased and the run regated A, B and C an extra time. Check `origin/main` before each hand-off to the merge train.
- A's two reviewers agreed on the same two blockers (duplicate message not shown at the field; no test for key clearing): the worker's browser test could not run on the Docker-less host, so the first gate was the first e2e run. Ask such workers for a component-level test of every visible message.
- A review blocker on C (card placement) arrived after the 20x load proof; the worker needed a second 10 min load loop. State the review bar in the brief when a fix touches measuring code.
- Gate queue ran a stale gate twice (B, C) because a fix landed while it was queued; steering the queue to stop an obsolete gate worked once the foreground wait ended.
- Owner mid-run instruction (Claude models fast for 30 min) cost one Astra review on A; two Opus reviewers replaced it.
- Merge reviews as fresh Opus agents with an explicit range-diff check worked for rebased heads.

## night-2026-11-28

- Merged 8 tickets (7 bundles, one unplanned tooling fix) in about 4.3 h, deployed once; summed estimates 22–36 h. Owner time 0 min.
- The first merge stopped on `wave merge-check` refusing every edit to an existing ADR file (D-173 meant number collisions). One ticket (#775, 0.9 h) fixed it; the same check still refuses edits to existing decision rows (F reverted a D-096 edit). Plan step: grep the bundles' docs paths for ADR or register edits and the check before the first merge.
- Stacking the next bundle on the previous bundle's gated head (it becomes main by fast-forward) saved a regate per bundle: D, B, C, E, F each gated once after the last fix; merging G before D avoided one more rebase and gate.
- Review loops: Astra found a narrower case per round on B (4 rounds) and F (5 rounds); the conductor named the blocker bar in the worker briefs and decided two findings itself (focus on body after Tab; zero-event change sets). A fix for review nits (B) introduced a new blocker: batch only criterion-bound fixes.
- New UI tabs break enumerating specs: F's seventh tab failed app-shell and compact-shell specs, which the Mac worker could not run (no Docker). Run such a worker's browser checks on a host with Docker or hand the fix to one (E's worker did).
- Nightly gate on the production host collided with a worker's isolated browser run (#777, 40 min vs 11): keep worker environments off the production host during the nightly window (01:30 UTC) or name it in the batch plan.
- Wave friction: no command records a plan entry, a merge or a bundle started by the conductor; the state file was edited by hand (as on 2026-11-26).
- Remote completions arrived reliably; `t3_thread_wait` returns about every 2 min, so the conductor looped waits with `untilDelegatedWorkSettled`.

| Implementer | Bundles | Avg review rounds | Review blockers | Gate failures | Tickets per hour |
|---|---|---|---|---|---|
| Opus 5.5 (Fast on, owner instruction for this night) | A–G | 2.9 | 13 | 3 | 1.9 (8 merged / 4.3 h) |

## day-2026-11-28

- Merged 2 of 4 bundles (#519, #371; 2 tickets) in about 0.7 h from start to last merge, against 3.5–6.5 h of summed estimates; no deploy.
- Two bundles (#737, #738) were new tickets cut from the #243 tech-debt list that the night batch had already shipped as #728 and #726; the worker found it in minutes. Plan step 1 must search merged PRs for each backlog row, not only for ticket numbers.
- #519 needed no source change (fixed by #609); the real work was proof: the conductor ran the recorded snapshot command with the private input and compared the 14 exported PDFs by hash. One Astra blocker asked for exactly that.
- #371 left tier none because stale former-names pins had to go; the ticket's tier line was wrong and a review blocked on it. Tickets should say the tier is computed, not set.
- Merging B before A (A still working) avoided a gate repeat; only A rebased, once.
- Remote worker completions arrived reliably; thread waits returned about every minute, so a loop of waits is the normal pattern.

| Implementer | Bundles | Avg review rounds | Review blockers | Gate failures | Tickets per hour |
|---|---|---|---|---|---|
| Opus 5.5 | A, B (C, D duplicates) | 2.0 | 2 | 0 | 3.0 (2 merged / 0.67 h) |

## 2026-11-26 batch (#505, #524, #487; first use of wave state and ingest)

- #524 was already merged on 2026-11-22 with the issue left open; the plan listed it unchecked (0 h).
- #505 took one fix round (a merge review reversed an approval). #487 took two (Astra findings, then a
  protected-path stop). Elapsed about 3.6 h from start to deploy against 8–15 h estimated.
- Blocked: the gate queue's sandbox could not build Docker images (`mkdir ~/.docker`); a slower-host
  gate always failed `wave.test.ts` (32 s against a 30 s limit). Fixed by #664, queue cause in #663.
- Wave friction: no event for "work started"; a `ready` bundle cannot return to working when review
  reverses approval (`child-failed` ignored). State was edited by hand twice.
- The owner had to answer three questions (signing approach, timing fix, protected paths) and nothing else.
- Skill changes: check `Protected paths:` for every release, docs-script or protected-prefix change at
  plan time; verify the issue is not already shipped; one fresh Opus agent may review and merge a small
  fix head; run a gate-queue Docker preflight before the first request.

## 2026-11-25 overnight (first D-194 run)

- Before D-194 (post-pilot run 2026-11-24/25): three orchestrators competed for gate hosts, load
  timeouts created 6 extra tickets, PRs opened before review, the owner ran deploy commands by hand.
- Merged all four bundles (gate and browser fixes, estimate reapply and diagnostics, deploy safety,
  and project and phase code display) and the deploy-record PRs. Both production deploys passed.
- The four estimates totalled 9–14 h of serial work (A 2.5–3.5, B 2.5–4, C 2.5–4, D 1.5–2.5 h).
  With parallel workers, the batch log puts first merge to last deploy at about 3 h elapsed.
- Wave merge-check needs the gate's own status text, a full pass except for tier none, and an exact
  review comment format. A gate child posted a second status. The queue now verifies publication.
- The Wave gate summary reported FAIL with an empty evidence directory even though the gate passed.
- `wave gate-run` forced the full gate on a rules-only change.
- The gate-queue thread now runs `scripts/gate.sh --base` directly and handles every gate,
  including tier-none PRs. The conductor host runs gates only as overflow.
- Mid-train records merges moved main and forced repeat gates for C. B's new tests exceeded their
  time budget until the allowance was adjusted. Astra dispatch needs the Codex provider ID.
- Stretch ticket #422 stayed on hold under ADR-093. The second deploy had a retention argument slip.

## overnight-2026-11-27
- Merged five bundles (B, C, D, E, F; 7 tickets) in order; deploy blocked by the F-14 check after the Next 16.4.6 directory rename.
- The gate queue on build-host failed (the Docker sandbox denied mkdir ~/.docker); every gate ran as overflow on production-host, about 30-40 min each.
- nightly-gate.sh starts at 01:30Z and collides with gates; a gate child auto-reran and overlapped a second gate (briefs now say: no auto-rerun).
- G (#423) needed three review rounds without converging; H (#268) needed a protected scripts/release path with no Protected paths line.
- A `Protected paths:` line must start the line in the ticket (a triage sentence containing it does not count); C was held until the line was reposted.
- Each rebase after a merge replays handoff-entry conflicts; E also needed a real test-fixture merge, so it got its own Astra recheck.
- A dependency bump that renames a package directory needs the F-14 list updated before the deploy window; plan the owner approval when triaging such a ticket.
- Bonus bundles I-L were not started: gates take 30+ min and run one at a time.

## daytime-2026-11-27
- Merged all five bundles (H #268, G #423, I #249/#232, L #358/#362/#265, K #361; 9 tickets) in about 3.8 h
  from start to last merge, against 10–14 h of summed estimates. No deploy: no runtime change. #360 was not
  built (no acceptance criteria or estimate; the spec gate held it).
- The gate queue on the gate-queue host worked all run: 16 requests, about 7–8 min per full gate. Superseded requests that
  were already queued still ran; a "skip it" message cannot reach a queued turn. Only queue a head when it
  is final, or accept the wasted gate.
- Gates found what workers skipped: standalone-trace inclusion, fixture-isolation pins, the new former-names
  check (merged mid-run by H, then tripped I, L and K), one flaky test (#712, one allowed rerun). Worker
  briefs must run the unit-group guard test, `pnpm docs:links`, `pnpm build` and the former-names check
  before every push.
- Review loops: I took four rounds and L five, each finding a narrower edge case. What ended them: the
  conductor set an explicit blocker bar (unmet criterion or real unsafe production effect) and recorded
  accepted fail-safe or out-of-scope findings in the review record. One L round was the conductor's fault (a
  wrong regex boundary in the fix brief).
- Early review on the pre-rebase head, then a re-confirm of the range-diff after the rebase, saved wall
  time. Building K stacked on L's head and rebasing onto L's final head (it becomes main by fast-forward)
  worked.
- The merge brief wrapped `wave merge-check --push` in `flock` on the ship lock; the script takes that lock
  itself, so it deadlocked for 30 min. Never wrap it.
- Remote completions from the worker-only host were sometimes not delivered; read the worker thread directly when it
  goes quiet.
- Usage: Opus Fast mode for the conductor, diagnosis, G fixes and all merge reviews; Sol and Astra at the
  priority tier (owner instruction 2026-11-27).

## night-2026-11-27

- Merged 14 bundles plus the J check (17 tickets) in about 6 h (estimates about 30 h) and deployed once as `9ead4bb8`, all probes green.
- Most time was re-work: every bundle was gated at least twice. Stacked rebases saved hours, but a gate fix on a lower bundle forced
  every bundle above it to rebase again (L, M, N, O).
- Gate failures the pre-push list missed: the full-worktree former-names scan (the standalone script passes), `unitGroupProblems`,
  `gate-slow-list`, `performance-lane`. Put them in every brief and run the whole non-database unit lane before pushing.
- Astra found a narrower edge case each round (G, M, C four rounds); the explicit blocker bar in round four ended them.
- The gate queue refuses a repeat run without `RERUN` and rejects a mistyped sha (copy it from `git rev-parse`).
- Antigravity Neon hit its limit twice (then Opus-in-Antigravity too): L, M, N and the rebases of C and I moved to Claude Opus.
- Opus vs Neon (rounds counted until approval; Neon figures include bundles Opus finished after the first rounds or the quota stop):

| Implementer | Bundles | Avg review rounds | Review blockers | Gate failures |
|---|---|---|---|---|
| Opus 5.5 | D, F, G, H, K, O (+J) | 2.2 | 8 | 2 |
| Neon | A, B, C, E, I, L, M, N | 2.75 | 14 | 5 |

## progress-ux-2026-11-29

- Merged 6 PRs (9 tickets) in 13 h 35 min (11:34Z–01:09Z, last merge), later than planned; one deploy as `1c51be99`, probes green, no rollback.
- Actual vs estimate (h): #790–#792 4.9 vs 16–25; #764+#768 6.1 vs 6.5–11; #766 1.0, #769 3.9 vs bundles 7–11 / 6.5–9; #765 9.6 vs 5–8; #767 13.5 vs 3.5–5.
- Review rounds, not coding, took the time: 10 distinct reviewed heads for #765 and 6 for #767, one more dialog or edge case per round. Per-case fixes never converged; one generic rule did, once reviewers blocked only on acceptance criteria or realistic-data defects. From round 2, tell the worker to build the generic mechanism plus a bypass-detecting test.
- The merge agent's own code-review found real data loss (unsaved dialog input lost on Back) that both approving reviewers missed. Keep the fresh merge review.
- Every merge moved main: the next PR rebased and re-gated (about 1 h each). Merge small independent PRs first; keep a stateful PR last only if it is small.
- `editing.spec` 3,000-item phase timing runs 8–9 s of a 10 s limit even on main and flaked at the gate (#811 item 8).
- Conductor handovers lost child completions; a watchdog was needed. The gate queue needs an explicit STALE note on every head move.
- Antigravity quota ended 11:35Z: Opus implementers ran via Claude, Sol on the three worker VMs; the owner shut those down during the run, gates moved to the gate host.
- A records PR (810, D-201 / ADR-105) merged after the six and moved main again.

## night-2026-11-29-followups

- Merged 6 PRs (6 tickets) in 3 h 30 min (01:37Z–05:07Z), one deploy as `192496f3`, probes green, no rollback; summed estimates 18.5–29 h. Actual from worker start (h): #808 0.9, #807 1.1, #806 1.6, #811 2.1, #746 2.3, #809 2.4 (estimates 1.5–2.5, 2–3, 2–3, 4–6, 6–10, 3–4.5).
- What worked: two workers in parallel, ticket order relaxed (a ready bundle merged ahead of its turn, recorded); the blocker bar from review round two; fresh merge agents; the large-project test under load in the worker brief found the slow phase editor before the first push.
- What cost time: every merge moved main, so the next PR rebased and re-gated; the 3,000-phase editor test failed one gate run per merge (#807, #746) until #811 gave it a measured budget; #809 needed three Astra rounds; a gate-red issue (#816, same test) blocked the deploy until the conductor closed it with the passing gate. Close such an issue before the deploy, not during it.
- Workers on the second server once got a read-only `.git` on the served checkout: the retry-in-a-fresh-clone workaround worked; brief workers to clone when the checkout is read-only.
- The merge agent froze once by holding the merge lock itself; the brief now says not to hold it.
- Gate queue replies stayed correct over 13 requests but suggested a handover at 8; no handover was needed.

## batch-2026-12-05-night

- Merged 2 PRs (3 tickets) plus a no-code rehearsal (#602, all steps PASS) in about 1 h 45 min from start to last merge; one deploy as `cb1ac402` (00:08Z), probes green, no rollback; summed estimates 10–17 h. Actual from worker start (h): #937 1.2 (6–10), #987+#992 1.7 (3–5), #602 0.4 (1–2).
- Neon (owner-approved mid-run) was the second reviewer for #937 and #987/#992: it found two real retired-item edge cases in #937 that Opus approved; no usage limit hit, fallback unused. Bundle A ran on an owner workstation outside the compute pool, by owner approval for this batch only.
- What cost time: gate failures were not code defects: low disk on the gate host (2.2 GB free; pruned Docker build cache), then two gate-config bookkeeping misses (new test files need `config/gate/test-tiers.json` entries; a `gate-map.json` edit needs `pnpm test:fixtures:refresh gate-wrapper`). Put both in the worker brief for any new test file.
- Ready bundle B merged ahead of A (recorded); A rebased once and re-gated. Review fix commits that touch only docs still needed a new full gate run (the queue did not use carry-over).
- `task-cleanup.sh` does not run on the Mac worker host (needs newer bash and GNU `realpath -m`); the worker used the approved manual teardown and lost its evidence archive. Make the script portable or run cleanup from a Linux host.

## batch-2026-12-06-night
- Merged 3 PRs (#1004 bundle A, #1005 handoff trim, #1006 release prep v0.8.1) in about 55 min of agent time (17:53Z–18:44Z); #972 was drafting only (table posted on the ticket, awaiting owner approval); summed estimates 3–6 h. Actual from worker start (h): A 0.5 (1.5–2.5), B 0.5 (1–1.5), C 0.5 (0.5–1), R 0.3 (1–1.5). Deploy/tag/signing left to the planning thread by owner decision mid-run.
- Neon (second reviewer for A, C, R; drafter for B) hit no usage limit; fallback unused. Its round 1 on A found two real blockers Opus approved (uutils `date` exec check, renamed @smoke test missing from `config/gate/browser-smoke.json`): keep a Neon reviewer that actually runs the code on a uutils host.
- Opus children self-reported effort low (once "low–medium") despite effort=medium on every dispatch; the Opus reviewer for the #972 table had to run on the second agent server because the Neon draft file lived there (mac could not read it): have drafters write deliverables to a shared place (the repo scratch or a ticket comment).
- Rebase after the first merge changed C's head, so Neon re-reviewed and the queue re-gated (tier none, quick); R was prepared in parallel and rebased once after C merged, so only one full gate ran for it.
- Aborting a running gate for a superseded head worked via a queued message to the idle gate queue (steer fails when no turn runs).

## batch-2026-12-06-v082
- Merged 3 PRs (#1011 bundle A, #1012 bundle B manuals, #1013 release prep v0.8.2) in about 1 h 35 min (19:17Z–20:50Z); summed estimates 8–13 h. Actual from worker start (h): A 0.5 (2–4), B 1.0 (5–8), R 0.5 (1). Tag, signing, publication and deploy left to the planning thread (v0.8.2 ready message sent).
- Neon second-reviewed A, B and R with no usage limit and no fallback. Its round 1 on R found a real blocker Opus only marked non-blocking: install-linux.pdf and testing-instructions.pdf left at v0.8.1 (the worker skipped the rebuild because of PDF timestamps). Put "regenerate the install and operator PDFs for a version bump" in the release-prep brief.
- Opus reviewers self-reported effort medium; the Opus manuals worker self-reported high.
- Stacking worked: B started from A's pushed branch and became a fast-forward on main after A merged, so no rebase or re-gate was needed; the gate for R ran once for the superseded head, was stopped by a queued message, and re-ran on the fixed head (one extra gate start, about 3 min lost).
- Owner did nothing during the run.


## batch-2026-12-09-review
- Merged 6 PRs (9 tickets) in 3.6 h (22:55Z–02:30Z); one deploy as `7948d84f` (migration 0037), probes green, no rollback; summed estimates 21.5–33 h. Actual start to merge (h): J 0.6 (4–6), S 1.2 (3.5–5.5), C 1.5 (3–4.5), P 1.8 (6–9), B 2.9 (4–6), T 0.6 (1–2). X (#1044) stayed blocked on the owner's column layout.
- Stacking and re-stacking (C and P on S, B on P) caused repeated rebase, re-review and re-gate cycles. Decide the merge order early, or keep later bundles unstacked until the predecessor is gated.
- New guard failures surfaced only in the full gate: B needed 3 gate-fix rounds (migration-0037 test pins, recovery role grants, query budget). A worker adding a migration or a workspace read runs the migration pin tests, the recovery-role test and the query budget test before pushing.
- Adding wave files needs a fixture-hash refresh in `config/unit-test-groups.json` (T needed an extra commit). The gate queue forced `--full` for T.
- The last bundle of a batch that adds or renames tests refreshes the nightly records (#1055).
- Background `sleep` returned instantly in the conductor harness; use thread wait loops.
- The Windows worker (S) could not capture screenshots; an Opus helper on the secondary agent server recaptured them. The `gh` CLI cannot attach images to a PR, so C's screenshots stayed as task evidence.
- `task-cleanup.sh` removed C's ignored `.tmp/` screenshots without archiving them: container-written files were not archivable. Chown the worktree before cleanup, as the gate-run notes say; only the reviewer's copy survived.
- Owner did nothing during the run.
