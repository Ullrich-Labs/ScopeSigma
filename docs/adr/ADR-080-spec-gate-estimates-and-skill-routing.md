# ADR-080 — Spec gate, ticket estimates and skill routing

**Status:** Accepted by the owner on 2026-11-09 (D-146): "Yes, I approve your
suggestion. Will the rules be strict and force me to follow them? I want this!" Amends the
delivery workflow of D-070 / ADR-037 and D-084 / ADR-041. Product scope, model routing
(D-138 / ADR-076), review tiers and permission gates are unchanged.

## Context

The owner is an automation engineer, not a software developer, and wants one standard
process: specification-driven development built on the Matt Pocock engineering skills
(configured 2026-11-09). Until now a chat instruction was enough to start a code change, so
scope, acceptance criteria and size were often implicit. GitHub Spec Kit was considered as a
second toolset; it is a complete pipeline of its own and overlaps every stage already chosen.

## Decision

1. **Spec gate.** No behaviour change is edited without a ticket: a GitHub issue labelled
   `ready-for-agent` with acceptance criteria and an estimate. The gate binds every thread
   and every agent, and binds the owner's direct requests too. There is no skip; the
   fastest path is a mini-ticket the agent drafts and the owner confirms.
2. **Refuse and open the path.** An agent asked for a change without a ticket holds the
   edit, says so, and starts the matching path in the same reply: mini-ticket, interview
   (`grilling` + `domain-modeling`, then `/to-spec` and `/to-tickets`) or `diagnosing-bugs`.
3. **Estimates.** Every ticket carries hours to shipped as a range plus owner time, shown
   unasked when the ticket is proposed, in the ticket, and when work starts. The actual is
   recorded at close and calibrates later estimates.
4. **Skill routing.** Model-invoked skills are bound to situations in
   [spec-driven-workflow.md](../agents/spec-driven-workflow.md). `/implement` runs inside
   the existing task workflow, which wins over every skill on conflict: workers do not commit, the skills'
   `code-review` adds to independent review, and `docs/DEVELOPMENT_HANDOFF.md` stays the
   only handoff record. `/implement-spec` and `/handoff` are not used.
5. **Spec Kit is not installed.** Two of its ideas are adopted as read-only checks: a
   requirements check before the spec is published and a consistency check after the tickets.
6. **Exempt from the gate:** read-only work, records, review fixes inside the current
   ticket's acceptance criteria, running recorded deploy and operations procedures,
   throwaway prototypes that merge nowhere, and changes to agent rules or decisions, which
   follow the decision-register and ADR route.

## Consequences and validation

Small requests cost one confirmation more than before; in return every change has a stated
scope, acceptance criteria and size before work starts. The gate is an instruction to
agents, loaded in every thread through AGENTS.md. It is not a mechanical lock: an agent
that ignores its rules is not stopped by tooling. A harness hook that blocks edits outside
a ticket branch would be a separate owner decision. Codex workers do not yet have the
skills plugin; until the owner installs it, the test-first discipline travels in the brief.

Documentation and rules only: no application, schema, migration or deployment change. One
independent Astra review applies; the application gate does not.
