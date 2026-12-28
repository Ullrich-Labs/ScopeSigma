# ADR-014 — Containerized cross-platform runtime

**Status:** Accepted

Operated runtime amendment, 2026-10-17: D-079/D-080 / [ADR-039](ADR-039-dell-linux-release-and-production-runtime.md)
set the Dell Linux host as the release platform and run live from the built `runtime`
image; the shared Compose architecture below is unchanged.

Initial release scope amendment, 2026-10-03: [ADR-031](ADR-031-windows-only-initial-internal-release.md)
limits the initial internal release to tested Windows/Linux containers. The common
architecture below remains; macOS/Apple-silicon requires actual-host verification
before support is claimed.

## Context

ScopeDelta must be developed and run from both Windows and macOS hosts. Supporting a
native application process alongside several interchangeable database-provisioning
paths creates multiple environment combinations and increases setup and verification
work.

## Decision

ScopeDelta uses one Docker Compose architecture for local development and V0
self-hosting:

- the Next.js application runs in a Linux container;
- PostgreSQL runs in a Linux container with a named persistent volume;
- committed database migrations run in a one-shot container after PostgreSQL is
  healthy and before the application starts;
- quality and migration commands run in containers rather than depending on
  host-installed Node.js, pnpm, PostgreSQL, or browser tooling;
- the host publishes only the application loopback port by default;
- runtime configuration remains environment-driven, and application/domain code does
  not call Docker-specific APIs.

The same Compose project and Dockerfile are used on Windows and macOS. Images and
dependencies selected for V0 must support both `linux/amd64` and `linux/arm64` so an
Apple-silicon Mac does not require a separate architecture.

## Consequences

- Docker Desktop with Docker Compose is the single host runtime prerequisite.
- Local startup is consistent across supported hosts and cannot accidentally use a
  different host Node.js or PostgreSQL version.
- Container builds and filesystem access may be slower than native development,
  especially on desktop virtualization hosts.
- Docker Desktop installation, resource allocation, organizational licensing, and
  updates become operational prerequisites.
- PostgreSQL data lives in a Docker named volume and must be backed up with PostgreSQL
  tools; the volume itself is not the recovery artifact.
- A future orchestrated deployment may consume the same application image, but adding
  Kubernetes or another orchestration layer is not part of V0.
