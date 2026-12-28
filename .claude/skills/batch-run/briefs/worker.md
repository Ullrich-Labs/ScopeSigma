<!-- Conductor fills <…>. delegate_task, Sol, on the planned host. -->
Implement ScopeDelta bundle <id>: tickets <#…> (read each ticket and its latest triage comment;
they are the spec). Base <sha>. Branch task/<slug>.

1. Checkout sync rule first (hostname, branch, HEAD, dirty; clean main → fetch + ff-only pull;
   base must be an ancestor; otherwise stop and report). Create your own worktree from the base.
2. Implement only these tickets. Never touch package.json or pnpm-lock.yaml unless the ticket has a
   `Protected paths:` line naming them.
3. Checks before pushing: lint, typecheck, the affected unit tests<, focused e2e in your own
   isolated env — only if this host may run one>. Do NOT run scripts/gate.sh. Do not merge or deploy.
   For new routes, tests, migrations or tab stops, check the diagnostics catalogue, unit test groups and gate tiers/selection counts, recovery runbook and accessibility tab-order spec respectively.
4. Commit, push the branch, open a DRAFT PR naming all tickets (`gh pr create --draft`). The PR body
   names each finished ticket as `Closes #N` on its own line and each tracking issue as `Part of #N`.
5. Final message, max 8 lines: PR, head SHA, what changed (plain words), checks run, open risks.
Stay available for review fixes on the same branch. Fix only the items on the review arbiter's fix list (D-217), with the smallest change and one regression test each. When the conductor confirms it is your turn
in the merge train, fetch `origin/main` and rebase your draft onto it once. If the conductor assigned
the last bundle's nightly records refresh, do it after this rebase and run the nightly drift checks.
Push with a lease and report the new head for the gate and review.
