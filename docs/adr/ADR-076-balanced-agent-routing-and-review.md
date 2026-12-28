# ADR-076 — Balanced agent routing and risk-tiered independent review

**Status:** Accepted by owner on 2026-11-06 (D-138), approving the model-usage
recommendation and requesting permanent rules. Amends the routing/review portions
of D-095 / ADR-041 and D-136; product scope and permission gates are unchanged.

## Context

The routing policy prioritizes quality and completed work over speed. Older instructions selected Astra xhigh/Fast for implementation,
Fast Sol workers and unconditional dual review. Additional servers are being prepared.

## Decision

1. The owner's global `~/.claude/CLAUDE.md` remains the authoritative mapping;
   `~/.codex/AGENTS.md` loads it for Codex. Approved defaults: Opus 5.5 Medium main
   orchestration and primary review; GPT-6.1 Sol High Standard implementation;
   GPT-6 Astra Medium Standard secondary review. Claude Fast is off. Explicit runtime
   settings and effective-setting evidence take precedence over assumptions about defaults.
2. Opus retains UI design ownership. Sol implements constrained approved designs;
   material visual decisions return to Opus. No silent model substitution or automatic
   effort downgrade; selective effort escalation must have a recorded task reason.
3. One fresh independent reviewer suffices for small slices: Opus for visual fidelity,
   Astra for logic/docs/tooling. Both review stateful/complex UI, transactions, migrations,
   imports, calculations, data integrity, security and release integration. Dual reviewers
   inspect the same recorded revisions independently before comparing findings.
4. Keep orchestration and handoffs focused, task scopes coherent and optional agents
   off by default. Re-check affected areas after fixes; avoid duplicate unchanged reviews.
   After roughly ten representative tasks, compare actual usage, confirmed findings,
   repair cycles, escaped defects and time before changing defaults.
5. Separate servers may host independent tasks with isolated worktrees/resources;
   obey existing concurrency and integration rules and avoid competing gates. This
   does not increase allowance or authorize off-device storage, new services or billing.
6. Supersede the earlier Fast/xhigh/mandatory-dual policy. At exhaustion checkpoint safely; no unapproved billing or model fallback.

## Consequences and validation

Update live global instructions and Codex defaults, project AGENTS, active redesign
briefs and handoff. Preserve previous global instructions/configuration for rollback.
A running conversation's model cannot be changed by editing a file; select Opus for
new orchestration sessions in the host. No application, schema, migration or deployment
change. Documentation/configuration checks and one independent Astra review apply;
application verification is not needed for this instructions-only change.
