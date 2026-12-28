# ADR-026 — M6 advancement and pending real-project evidence

**Status:** Accepted by the user — 2026-10-03

## Context

The user completed all 15 M5 synthetic user-test steps. The reviewed real-project
baseline comparison and original-source validation remained separate pending
evidence. After being asked about sequencing, the user explicitly requested both
to proceed with M6 keeping the real-project check pending and to complete that check.

## Decision

- Begin M6 under Prompt 06 while prioritizing preparation and execution of the
  real-project M5 evidence path wherever reviewed source inputs permit it.
- This advances product implementation while the real-project gate is open; it
  does not declare that gate passed, waive baseline validation, or establish
  original-source parity from synthetic or censored data.
- Source workbooks remain read-only. A real import requires the existing reviewed
  placement and source-bound preview/commit protocol. Missing business mappings or
  original source evidence are reported explicitly rather than invented.
- M6 retains its own verification and user acceptance gate. No M7 implementation
  or deferred F-001/F-002 feature is authorized by this advancement.
- Existing immutable revisions, historical baselines, approved calculators, local
  attribution, project isolation, and resource FTE semantics remain unchanged.

## Consequences

M6 implementation and the real-project evidence work can progress in parallel.
Delivery records must distinguish implemented, technically verified, user-reviewed,
and pending real-project evidence. A blocker in the latter does not stop independent
M6 work, and M6 completion cannot silently close the real-project gate.
