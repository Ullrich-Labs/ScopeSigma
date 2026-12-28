# ADR-097 — macOS production profile (launchd and native PostgreSQL), later

**Status:** **Accepted by the owner on 2026-11-23** (D-186, #534).
Acceptance covers recording the additive macOS production profile as later work. Implementation and
promotion require a separate approved spec and a new decision entry. ADR-039 and ADR-086 continue
to govern production and installation. The transition from local Linux amd64 releases follows
[ADR-096](ADR-096-secondary-dell-target-and-multi-arch-release.md).

## Context

ADR-039 defines one production runtime: the built `runtime` image under Docker Compose behind Caddy on the Dell
Linux host. A Mac mini may one day host an instance (for example for a small team). Running the container stack
on macOS adds a virtualization layer; a native service avoids it but is a different operating model, with a
different installer, backup path and update path. The owner decided on 2026-11-23 that this is later work and that
the Mac is not used for production testing in the first Mac-native milestone ("M1").

<a id="decision-proposed-later"></a>

## Decision

1. **Additive profile.** If built, a *macOS profile* runs the same production build of the application (Next.js
   standalone output, `NODE_ENV=production`) as a native process supervised by **launchd**, with a native Homebrew
   **PostgreSQL major 19** cluster on loopback, pinned and checked at start as described in [ADR-094 decision 7](ADR-094-native-macos-development-runtime.md#decision-proposed). The Dell
   profile (Compose, `runtime` image, Caddy) stays the reference production profile and is unchanged.
2. **Same product behaviour.** Request Host allowlist (ADR-035), loopback binding behind a reverse proxy, local
   unverified identity (ADR-044), write protocol, migrations and baseline rules are identical; the profile changes
   only how processes start, where files live and how services are supervised.
3. **Separate artefacts and spec.** A macOS bundle (launchd plists, a native installer and updater, backup and
   restore procedure with native `pg_dump`/`pg_restore`) is **a separate later spec** with its own tickets. The
   Linux release bundle, `install.sh` and `update.sh` stay Linux-only; the ADR-086 update safety rules (backup
   before update, rollback pairs, confirmed restore) must be re-proved for the native profile before it is used.
4. **Explicit non-goals.**
   - No production testing on the Mac in M1, no live data on the Mac, no pilot or V0 release claim for
     macOS, and no macOS support claim in README or `INSTALL.md`.
   - No change to the Dell installation, its backups or its Caddy configuration.
   - No Windows native profile.
   - No schema, calculation, identity or product-scope change.
   - Pilot start, off-device storage and new external services keep their owner-approval gates.
5. **Trigger to promote it.** The owner approves a specific spec for the macOS bundle in a new decision entry naming the spec.

## Consequences

- Recording the shape now keeps any later native development work (pins, clusters, bootstrap; deferred under D-183)
  reusable for a production profile without committing to one.
- A second production profile doubles the operations surface (updates, backups, incident handling); that is the
  reason it needs its own spec and acceptance.
- Rollback: not implemented, so nothing to roll back; withdrawing the later design is a one-line status change.
