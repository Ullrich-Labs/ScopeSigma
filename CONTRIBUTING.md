# Contributing

By submitting a contribution to ScopeΣ, you:

- license it to the public under AGPL-3.0-or-later; and
- grant the copyright holder, René Ullrich, a perpetual, worldwide, non-exclusive,
  irrevocable, royalty-free right to also license the contribution under other
  terms, including commercial licences.

You keep your copyright. This is permission, not a transfer of ownership.
You confirm that you have the right to grant these permissions. If your employer
owns the code, say so before opening a pull request; the contribution cannot be
accepted without that permission.

These terms let the copyright holder offer commercial licences: those licences
can only cover code the holder has the right to relicense. See
[LICENSING.md](LICENSING.md) and [LICENSE](LICENSE).

## Development

Runs anywhere Docker runs. Windows (Docker Desktop, Linux containers) is supported
for local use and testing through `scripts/deploy.ps1`. Linux x86_64 remains the
verified production and release-bundle platform.
See D-171 / [ADR-092](docs/adr/ADR-092-local-deploy-on-any-docker-host.md) and
[Local deploy](README.md#local-deploy-any-docker-host). Windows local deploy is
**NOT VERIFIED** until the owner's Windows Docker Desktop test passes. The
isolated environment and Node gate run on Linux and macOS with Docker Compose.
On Windows use Git Bash with Node.js and Python 3 on PATH, or run from WSL 2.
Windows host execution of the development tooling still needs verification.

Read [AGENTS.md](AGENTS.md), then the [development handoff](docs/DEVELOPMENT_HANDOFF.md) for
the current state. Every change starts from a GitHub issue labelled `ready-for-agent` and
reaches `main` through a pull request
([spec-driven workflow](docs/agents/spec-driven-workflow.md)).

- **Stack:** Next.js (App Router) and TypeScript, PostgreSQL with Drizzle migrations,
  TanStack Table/Query, Vitest and Playwright, all in Docker Compose. Layout:
  [repository architecture](docs/14_REPOSITORY_ARCHITECTURE.md#repository-layout).
- **Develop** in a linked worktree with its own Compose project, created by
  `scripts/isolated-dev-env.sh`
  ([isolated development environment](docs/operations/ISOLATED_DEVELOPMENT_ENVIRONMENT.md)).
  Never develop in the served checkout or on port 3000.
- **Verify** with `scripts/gate.sh --base <base revision>` in the worktree. It picks the fast,
  full or no gate from the changed paths and runs it in the `quality` container.
- **Synthetic demo data:** `pnpm scope:demo --synthetic` (also `scope:review-demo`,
  `scope:delta-demo`, `scope:editing-demo`), run inside the development `app` container.
- **README screenshots:** `docs/assets/readme/capture/run.sh`
  ([capture notes](docs/assets/readme/capture/README.md)).
- **Project export and import** (JSON transfer and refresh, ADR-050). The legacy workbook import was
  retired by D-167 ([import and Excel parity](docs/08_IMPORT_AND_EXCEL_PARITY.md)).
- **Build a release bundle** from a clean checkout at the release tag:
  `scripts/build-release-bundle.sh <tag> --out "$HOME/scopesigma-bundles"`
  ([docs/11, New server installation](docs/11_OPERATIONS_BACKUP_AND_SECURITY.md#new-server-installation)).
