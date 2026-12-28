# What runs where in CI

## Today

Developers work on macOS and Linux. The Mac uses OrbStack for the Docker backend.
The required verification runs on Linux in the Compose `quality` container. The
gate reads the changed paths and selects no checks for documentation-only
changes, a fast set for eligible UI changes, or the full set for other changes.
The nightly full gate on `main` also runs on Linux.

## The two layers

| Layer | What it checks | Where it can run |
| --- | --- | --- |
| Application | Portable code and behavior, including calculations, database-backed application tests, and browser workflows. | Linux today. A future native Mac backend could run the portable checks with Node.js, pnpm, and Homebrew PostgreSQL pinned to major version 19. |
| OS and platform | Behavior that depends on the Linux userland, container images, or a specific CPU architecture. Examples include deployment, update, and restore checks that exercise Linux tooling. | Linux, on the architecture the check covers. |

The native Mac fast and full gates are deferred. Native checks can help find
application bugs, while the Linux gate exercises the environment we ship.
Differences in filesystem behavior, Linux tooling, and CPU architecture can
surface failures that a portable check misses. Changing which backend can
authorize a merge requires a separate owner decision.

## When hosted CI becomes practical

The repository is expected to go public around December 6, 2026. The local
Linux gate remains authoritative. Before the first hosted run, the repository
must be public, the owner must explicitly approve the run, and the repository variable
`SCOPESIGMA_CI_ENABLED` must be set to `true`. The preview starts by manual
dispatch and uses synthetic data. It runs the existing full application gate
on native Linux amd64 and arm64 runners. When both pass, the platform jobs exercise install, update, and
rollback on amd64, and verify the image archive and smoke-test the runtime
on arm64. Local amd64 releases continue with the Linux full gate until the repository
is public and the owner approves enabling the separate release workflow under
[ADR-096](../adr/ADR-096-secondary-dell-target-and-multi-arch-release.md). Each
publication also requires explicit owner approval.

See the [CI switch-on checklist](../operations/CI_DESIGN.md#switch-on-checklist)
for preflight checks and the [release flow](RELEASE_FLOW.md) for publication.
