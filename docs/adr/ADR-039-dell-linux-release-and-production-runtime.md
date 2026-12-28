# ADR-039 — Dell Linux release platform, trusted-LAN access and production runtime

**Status:** Accepted by the owner on 2026-10-17 (D-079, D-080). Amends the release
platform of D-063 / ADR-031 and the operated runtime under D-037 / ADR-014.
Amended by D-171 / [ADR-092](ADR-092-local-deploy-on-any-docker-host.md) (local deploy on any Docker host).

## Evidence

The 2026-10-17 decision review (Jev triage plus independent review) found:

- The only operated and recently verified host is the Linux Dell server (Docker Engine,
  Compose). ULL-33/34/35 and the guided tour were verified there. The Windows evidence is
  historical (candidate `e539b3a`) and the Windows checkout is stale.
- The live app is served by Caddy at `https://scopedelta.example.internal` to the trusted LAN
  (192.0.2.0/24) and loopback, while several documents still required loopback-only
  access. LAN access was never recorded as a decision.
- The live app ran the Compose development target (`pnpm install && pnpm dev`,
  NODE_ENV=development, read-write bind mount of the live checkout). This caused the
  ~9.5-minute BP6 outage (pnpm no-TTY purge), a postgres recreation from config drift,
  and the umask 0600 backup failure. Git operations in that checkout changed the running app.

## Decision

1. **Release platform (D-079).** The initial internal release platform is the Dell Linux
   host with Docker Engine and Compose, served by Caddy over HTTPS at
   `scopedelta.example.internal` to the trusted LAN. Windows (Docker Desktop) is no longer the
   release gate; Windows and macOS remain NOT VERIFIED for current revisions. The shared
   Compose/Linux-container architecture of ADR-014 is unchanged.
2. **Trusted-LAN access (D-079).** Access is limited by the Caddy trusted-network policy
   and the application Host allowlist (D-068 / ADR-035). No internet exposure. Identities
   remain LOCAL_UNVERIFIED; View/Edit is accident protection only. A wider audience,
   another subnet or internet access needs a new decision.
3. **Production runtime (D-080).** Live serves the built standalone `runtime` image
   (`compose.pilot.yaml`, NODE_ENV=production, no source bind mount) on loopback port
   3000 behind Caddy. The development `app` service is not used on the live host.
   Each deployment builds a new image from a clean recorded revision, rebuilds the
   operations image from the same revision, and records the image identity.
   Development and review worktrees live outside the served checkout
   (`<task-worktrees>/...`); `.claude` is excluded from the image build context.

## Consequences

- Deployments need an image build and a short restart instead of a hot reload;
  no dependency install runs at container start.
- Release acceptance (ULL-45) and pilot approval (ULL-46) reference this platform.
- Dell-only settings (container user, profiles, port, allowed hosts, actor defaults) stay
  outside Git in `<site-compose-override>` and the live `.env`;
  the deployment record lists them without secrets.
- No schema, calculation, authentication or product-scope change.

## D-089 migration/runtime cutover (ADR-045)

For migration `0012_d089_phase_resolution_mode`, stop all application readers and writers,
apply the additive migration, then start the compatible runtime from a clean recorded
revision. The migration audits pointers, membership and seals and refuses corrupt history;
it adds interpretation metadata using a constant fast default, then removes that default.
No existing association, membership, revision, seal or stored report is rewritten.

Image rollback after this migration is incompatible even before a new baseline exists:
old baseline inserts omit the mandatory mode and fail closed. Old reads cannot interpret
`CAPTURED_PHASE` baselines and can show wrong demand. Use a compatible image or roll
forward. A database restore requires explicit owner approval. Never relabel baselines
or restore a permissive column default. Keep readers stopped during the cutover.

Before running examples, replace angle-bracket placeholders with the installation values
kept in the private site record (available to the operator).
