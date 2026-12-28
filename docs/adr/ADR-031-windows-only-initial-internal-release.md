# ADR-031 — Windows-only initial internal release scope

**Status:** Accepted by the user on 2026-10-03.

**Amended 2026-10-17 by D-079 / [ADR-039](ADR-039-dell-linux-release-and-production-runtime.md):** the initial
internal release platform is the Dell Linux host behind Caddy on the trusted LAN. The
Windows text below is historical; Windows and macOS are NOT VERIFIED for current revisions.

## Context

D-037 / ADR-014 establish one Docker Compose architecture for Windows and macOS,
including Apple-silicon compatibility. M7 local technical verification passed on
Windows with Linux containers. No actual Mac host has been tested. Shared Linux
containers are not evidence of Mac host behavior.

While closing the remaining M7 operating gates, the user was offered an actual-Mac
verification path or an explicit initial platform-scope change. The user selected:

> Approve a Windows-only initial internal release scope

## Decision

The initial internal release is limited to the verified Windows host configuration
using Docker Desktop and Linux containers. Actual macOS/Apple-silicon verification
is deferred as a prerequisite to any later claim of support on that platform.
It remains **NOT VERIFIED**, not PASS and not silently waived.

The common Compose architecture and intended multi-architecture portability in
ADR-014 remain. This decision changes the initial release scope, not application
behavior, schema, calculations, immutable history or deployment architecture.
It does not introduce a native Windows runtime or authorize future features.

## Consequences

- The actual-Mac gate no longer blocks this explicitly Windows-only initial scope.
  Before widening scope, run and record actual host-specific startup, migration,
  quality, browser, built-runtime and recovery evidence on the intended Mac.
- Preserve historical Windows test manifests and the candidate binding to
  `e539b3a`; no test was rerun or relabelled by this decision.
- Routine backup arrangements and off-device recovery proof remain open.
- Bounded pilot launch and final V0 release approval remain separate owner decisions.
  This platform selection grants neither approval automatically.
- Original non-censored validation remains `PENDING_REFERENCE` under ADR-024;
  accepted guided tests and the completed censored-source rehearsal stay accepted.

The decision is an owner declaration with LOCAL_UNVERIFIED attribution, not an
authenticated sign-off. D-063 and the M7 release package record its current scope.
