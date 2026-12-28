# 03 — Technical Architecture

## Architecture style

ScopeΣ V0 is a TypeScript modular monolith:

```text
Browser / installed PWA shell (optional)
        |
        v
Next.js App Router
  - server-rendered application shell and non-grid pages
  - client-side Scope/Calculations workspace
  - route handlers for interactive operations
        |
        v
Application services
  - project mutation protocol
  - import preview/commit
  - baseline creation
  - delta generation
        |
        +------------------------------+
        |                              |
        v                              v
Pure TypeScript domain modules       PostgreSQL
  - calculators                      - transactional state
  - rollups                          - immutable revisions
  - allocations                      - baselines
  - delta arithmetic                 - Change Sets/audit
```

No separate service is required for V0.

## Recommended stack

- Next.js App Router;
- TypeScript strict mode;
- Node.js runtime;
- PostgreSQL;
- Drizzle ORM and committed SQL migrations;
- Zod input schemas;
- Decimal.js or equivalent;
- TanStack Query;
- TanStack Table + TanStack Virtual;
- Tailwind CSS and shadcn/ui-compatible primitives (as implemented: custom CSS, see the note below);
- Vitest;
- Playwright.

Codex must verify current compatible versions in official documentation before installing packages.

Styling note (2026-11-01, D-115): the repository established custom CSS
(`src/app/globals.css` plus route-level CSS) as the compatible alternative to Tailwind utilities and
shadcn/ui primitives. Tailwind stays installed for its Preflight reset; the markup uses no
Tailwind-only utility classes. Removing it needs a screenshot-proven no-visual-change task.

## Module boundaries

Recommended structure:

```text
src/
  app/
  features/
    projects/
    scope/
    estimates/
    phases/
    baselines/
    delta/
    imports/
  domain/
    estimation/
    hierarchy/
    allocations/
    baselines/
    delta/
  application/
    services/
    commands/
    queries/
  db/
    schema/
    migrations/
    repositories/
  identity/
  shared/
```

The exact folder layout may adapt to repository conventions, but these ownership boundaries must remain clear.

## UI data path

The Scope and Estimates tabs share one client-side workspace route. Switching between them must not trigger a full route replacement that loses:

- project;
- expanded hierarchy;
- filters;
- search;
- selected work package;
- scroll position where practical.

Use route handlers and TanStack Query for this workspace. Server Components may load the shell, project list, Baselines page, and other non-grid surfaces.

## Project-scoped transaction boundary

The project row is the V0 consistency lock.

Every project mutation locks the project row before reading other project-scoped state. This intentionally serializes commits within one project while allowing:

- concurrent reading;
- users preparing edits simultaneously;
- independent projects committing concurrently.

This is conservative and acceptable for V0. Fine-grained concurrent writes may be evaluated later from measurements.

Project creation is the narrow bootstrap exception: because no row exists yet, one
transaction inserts the project at sequence 1 together with its bootstrap Change Set,
audit event, and idempotency receipt. After that commit, every project-scoped mutation
locks the project row first. Creation and project-transfer import first acquire the same
per-code advisory lock and reject codes that collide after normalisation. A transfer import
creates its own `IMPORT` Change Set and `PROJECT_IMPORTED` event, inserting the project at
sequence 0, its content at sequence 1, then advancing the counter to 1 in that transaction
(ADR-052). It does not create a `BOOTSTRAP` Change Set.

## Coherent reads

A report or Estimates-tab query that spans multiple entities uses a pinned sequence:

1. read `projects.change_sequence = N`;
2. resolve each stable entity to its latest revision where `project_sequence <= N`;
3. return `N` with the response.

Casual single-row browsing may follow current pointers. Any total, validation, report, baseline preflight, or multi-row calculation review must use a coherent sequence.

## Baseline consistency

Baseline creation locks the project row first and records the current `change_sequence` as `snapshot_sequence`. It then captures exact current scope, estimate, and phase revisions.

Because no project mutation can commit while the lock is held, the baseline cannot contain a torn combination of revisions.

## Optimistic edit detection

The client submits the revision ID it loaded. The application service verifies it after the project lock is acquired. If it is no longer current:

- no revision is inserted;
- no Change Set is advanced;
- return HTTP 409;
- include the base, proposed, and current values needed for a review UI.

V0 requires safe conflict detection and deliberate reapply. It does not require automatic three-way merging.

## Import architecture

```text
source workbook/file
  -> source adapter
  -> normalized staging records
  -> validation report
  -> user-approved mapping/evidence
  -> guarded atomic commit
```

Preview records the observed project sequence. Commit fails and requires re-preview if that sequence changed.

V0 supports one or more explicit adapters for the supplied workbook versions. Do not create a generic spreadsheet DSL.

## Identity architecture

Use an interface such as:

```ts
interface IdentityProvider {
  getCurrentActor(): Promise<{
    userId: string;
    displayName: string;
    assurance: "LOCAL_UNVERIFIED" | "ENTRA_VERIFIED";
  }>;
}
```

V0 uses a local provider configured by browser/local settings or environment. It must not read a remote browser user's operating-system username and represent it as verified.

## Deployment and database provisioning

ScopeΣ has one V0 runtime architecture: Docker Compose with Linux containers.
The verified production and release-bundle platform remains Linux x86_64; the Dell
Linux host serves the built `runtime` image behind Caddy on the trusted LAN
(D-079/D-080, [ADR-039](adr/ADR-039-dell-linux-release-and-production-runtime.md)).
Any Docker host may run the local deploy through `scripts/deploy.sh` or
`scripts/deploy.ps1` (D-171 / [ADR-092](adr/ADR-092-local-deploy-on-any-docker-host.md)).
Windows Docker Desktop is supported for local use and testing, but remains
**NOT VERIFIED** until the owner's Windows test passes.
An exact request Host allowlist guards every route ([ADR-035](adr/ADR-035-explicit-request-host-validation.md)).
The Compose project runs:

- the Next.js application;
- a one-shot committed-migration job;
- PostgreSQL with a named persistent volume;
- clean-database and quality-check jobs when explicitly requested.

The server makes no outbound tracker call. Report a bug opens a prefilled new-issue URL in the
browser with the reporter’s own GitHub account (D-170, [ADR-091](adr/ADR-091-bug-report-prefilled-github-link.md)).

The production host needs Docker Engine and Compose. The application, PostgreSQL and
migrations run inside Compose. Database access remains connection-string driven, and
application and domain code are independent of Docker and macOS.

The owner accepted the Trim scope on 2026-11-23. Development continues in parallel on
Linux servers and macOS. The [Mac gate host](operations/MAC_GATE_HOST.md) uses
Lima for its Linux Docker VM. The [Mac bootstrap script](operations/MAC_BOOTSTRAP.md)
checks the OrbStack toolchain for the separate local development setup.
[ADR-094](adr/ADR-094-native-macos-development-runtime.md) covers Linux-only test
classification, the Node gate wrapper with its Docker backend, and verification database
validation for an explicit loopback host:port. The Linux Docker gate remains authoritative
for merges and releases, and the nightly full gate stays on Linux. The native fast gate
(with a PostgreSQL major 19 pin), six-cluster supervisor and native full gate are
deferred and each requires a separate owner go-ahead.
See [ADR-095](adr/ADR-095-native-full-gate-authoritative.md) for gate authority.

[ADR-096](adr/ADR-096-secondary-dell-target-and-multi-arch-release.md) keeps the Dell
Linux host as a supported secondary target and sets the release target to Linux amd64 and
arm64 images built natively in hosted CI. The Linux full gate remains required on release
and release-candidate tags and before major releases (changes to the `0.y` part of the
version). Hosted verification can run once enabled. Local Linux amd64 releases continue
with the Linux full gate until the repository is public and the owner approves enabling
the separate release workflow. Each publication also requires explicit owner approval.
The existing bundle and updater stay amd64 until a separate spec changes them.
[ADR-097](adr/ADR-097-macos-production-profile-later.md) records a later additive macOS
production profile that requires its own approved spec. Linux amd64 remains the verified
production platform until arm64 passes the Linux full gate.

## SharePoint and Microsoft Project

Neither is part of the V0 runtime architecture.

Future adapters may:

- store source files and issued reports in SharePoint;
- accept controlled Microsoft Project TSV/CSV exports.

The domain core must not depend on Microsoft APIs.
