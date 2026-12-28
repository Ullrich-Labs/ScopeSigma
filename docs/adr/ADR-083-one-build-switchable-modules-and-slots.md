# ADR-083 — One build with per-instance switchable modules and slots

**Status:** Accepted by owner on 2026-11-10 (D-149). A design rule for features built after V0. Extends
[ADR-003](ADR-003-nextjs-modular-monolith.md) (one deployable application). Decides no feature and schedules
nothing; the D-096 scope freeze is unchanged. Documents only: no code, schema, migration or configuration change.

## Context

The owner asked whether ScopeDelta should move to a "package management" approach: install on each customer or
server instance only the features it needs, keep the application lean, enable features on request, and allow
features that contradict each other by permitting only one of them. Examples named: sign-in methods, analyses
and integrations.

What exists today (checked on `f15d827`):

- One live instance on the trusted network; external and customer access is not allowed (D-079/D-080,
  [ADR-039](ADR-039-dell-linux-release-and-production-runtime.md), docs/11). The demo and recovery instances
  are internal.
- Per-instance settings are environment variables only (`src/config/environment.ts`, `.env.example`). There are
  no feature switches, no settings tables and no module registry.
- One case of mutually exclusive options is already anticipated: sign-in. An `IdentityProvider` interface exists
  (`src/identity/identity-provider.ts`, [ADR-004](ADR-004-local-identity-then-entra.md)).
  [ADR-099](ADR-099-sign-in-and-project-access.md) decision 6 confirms that a signed-in instance has no local fallback.
- The calculator registry (`src/domain/calculators/registry.ts`) dispatches by hardcoded branches; it is not a
  plug-in mechanism.

The owner's answers in the design interview (2026-11-10): the bloat to avoid is mainly screen clutter and the
security surface of code that runs unused, and maintenance effort should not get worse; few instances are
expected, each installed and updated by the owner; selling features separately is not a goal now; customer
instances are a door to keep open, not a plan.

## Decision

1. **One codebase, one image, one database schema on every instance.** No separately installable packages.
   Every instance runs all migrations. A module that was never enabled leaves its tables empty; switching a module
   off later keeps its stored data, which is unreachable while the module is off.
2. **Two kinds of optional things.**
   - A **module** is on or off for the instance (for example an integration or an analysis).
   - A **slot** has exactly one active option per instance (for example the sign-in method). The existing
     `IdentityProvider` interface is the first slot.
3. **Instance configuration.** Enabled modules and the chosen option per slot are set at deploy time with the
   instance's other settings, read and validated at startup, and changed by a restart. There is no admin screen
   and no settings table for them. An invalid combination stops the application from starting.
4. **Off by default, explicit choice.** A module is off unless the instance configuration switches it on, so an
   upgrade never makes a new module appear on an existing instance. A slot requires an explicit choice; a missing
   choice stops startup and never falls back silently.
5. **Off means unreachable.** A disabled module shows no screens or controls, its server routes answer
   "not found", and it runs no background work. Hiding it in the interface alone is not enough.
6. **Boundaries.** The core never depends on a module. A module depends only on the core; a dependency of one
   module on another needs its own decision. The aim is test effort that grows mostly per module; where modules meet
   in shared screens or data, combinations still need tests.
7. **Core by default.** A new feature belongs to the core unless it connects to an external system, is one of
   several exclusive options, or is clearly needed by only some instances.
8. **Changing a slot's option later is a planned migration** with its own recorded procedure, not a switch.
   History is immutable and records its actor, so changing the identity source needs a mapping step.
9. **No framework up front.** The mechanism is built with the first post-V0 feature that needs it, under that
   feature's own ticket and decision. Until then this ADR binds design only: a new feature must not be built in
   a way that prevents rules 1 to 8.

## Options considered

- **Separately installable packages per instance.** Rejected. It needs version compatibility between packages,
  migrations per package and a test matrix per combination. With few owner-run instances it buys only smaller
  images, which is not a problem here, and it raises maintenance effort.
- **Per-customer builds or branches.** Rejected for the same reasons, plus diverging code.
- **Hide unused features in the interface only.** Rejected: the unused code would still be reachable on the
  server.
- **Switches stored in the database with an admin screen.** Not now: it adds tables, an interface and an
  authorization question while there is one instance and no verified sign-in.

## Consequences

- Clutter and security surface are addressed by rule 5. Maintenance effort is contained by rules 6 and 7, not
  reduced: every module and slot option adds tests. How the gate covers each slot option is decided with the first
  slot that has two options.
- All code ships in every image, so a dependency of a disabled module is still part of the image and of
  `pnpm audit`.
- Licensing, pricing tiers and customer-run instances are out of scope. A wider audience still needs its own
  decision (ADR-039). A configuration switch can later be tied to a licence without changing this design.
- [ADR-099](ADR-099-sign-in-and-project-access.md) accepts [ADR-068](ADR-068-sign-in-and-roles.md)
  with amendments. Its explicit unprotected local mode is one option of the sign-in slot under rules 2 to 4 and 8.
- Backlog items in docs/09 that fit rule 7 (Microsoft Project import, SharePoint integration, the AI-agent
  interface, Microsoft sign-in) are designed as modules or slot options when they are scheduled.
- Nothing is built now, so there is no deploy and no rollback step.
