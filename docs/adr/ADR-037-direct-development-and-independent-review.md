# ADR-037 — Direct development and independent review

Status: Accepted by the user on 2026-10-13. Decision: D-070.

## Decision

Stop using Paperclip for ScopeDelta delivery. Work directly from the repository,
with one implementation owner and focused independent review of meaningful
changes. Keep review findings tied to the actual diff, tests and observed behavior.
Use a separate review context; avoid repetitive role handoffs and unchanged reruns.

Give short, action-oriented updates and recommend a solution when a real decision
is needed. Complete routine work within the approved scope without asking the user
to approve obvious next steps. Existing permissions and material decision gates
still apply. Archived Paperclip invocation caps, role assignments and dispatch
procedures are historical operating records, not requirements for future direct work.

The proposed Claude Code / Codex arrangement is a future tooling choice. This
decision neither installs that tooling nor assumes a subscription, model or access
grant. The repository and evidence can be used by either agent once configured.

## Preservation and exit

- Commit reviewed candidates on their existing separate branches; do not infer
  integration, deployment or owner acceptance from a task's historical Done state.
- Preserve the existing Dell hostname configuration in its own commit.
- Keep the portable backlog and handoff in Git. Retain the original task comments,
  decisions, logs and service data privately on the Dell.
- Pause dispatch, verify no active or queued runs, then disable and stop the
  Paperclip user service. Preserve a cold instance backup and original installation.
- ScopeDelta's Compose runtime and PostgreSQL continue independently. Shared Caddy
  and monitoring remain running. No schema or product behavior change is required.

## Consequences

Git and [DEVELOPMENT_HANDOFF.md](../DEVELOPMENT_HANDOFF.md) are the continuation
entry point. Paperclip links in historical reports remain provenance, not live
dependencies. Final V0 acceptance, pilot authorization, original-source validation
and future scope retain their existing boundaries. Windows-only initial release
policy and backup policy are unchanged.

Do not restart Paperclip for routine development. A deliberate rollback can use
the retained service and data; agents remain paused until separately resumed.

## Amendment — Jev triage at gates (D-083, 2026-10-17)

**Superseded by D-095 (2026-10-31):** Jev triage at gates is retired (review F-6).
The text below is historical; independent review follows D-095 tiered routing.

TypeSafe Jev may be used for two measured purposes only: decision-register triage before
owner gates (pilot start, V0 acceptance, next-scope selection, or a major platform or
operations change) and checking documentation statements against observed facts. Jev
output is triage that Claude reviews before any record changes; it never approves.
The tools and run records live outside the repository in `<operator-home>/setup/tools/jev-triage/`
(see its README for the evidence checklist, thresholds and results). No workbook data,
backups, credentials or personal data are sent. Stop using a use after two gate runs if
it misses more than about 20% of final revisit items or its high-confidence precision
falls below about 80%.

Before running examples, replace angle-bracket placeholders with the installation values
kept in the private site record (available to the operator).
