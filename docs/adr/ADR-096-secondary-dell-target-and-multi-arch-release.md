# ADR-096 — Dell as secondary target; multi-architecture Linux image release

**Status:** **Accepted by the owner on 2026-11-23** (D-185, #533).
This amends the release target in ADR-039 and ADR-092. The existing deployment procedure and local
amd64 release process continue. Local releases use the Linux full gate until the repository
is public and the owner approves enabling the separate release workflow.

## Context

ADR-039 made the Dell Linux host the release platform (see the private site record for the host mapping), running the built `runtime` image
behind Caddy; ADR-092 kept Linux x86_64 as the only verified production and release-bundle platform and the
bundle `scopesigma-<label>-linux-amd64.tar.gz`. With a Mac mini (Apple silicon) as a development machine
alongside the Linux servers, images built there are `linux/arm64` unless cross-built, while the Dell host is `linux/amd64`. Emulated
cross-builds are slow and a poor basis for a release. The repository goes public around 2026-12-06 (planning
figure), which makes hosted CI runners available.

<a id="decision-proposed"></a>

## Decision

1. **Dell stays, as a secondary target.** The Dell Linux host remains a supported production and
   development target with its runtime, Caddy, access rules and deploy procedure unchanged (ADR-039 decisions 2 and
   3, D-080, D-129). "Secondary" means it is no longer the only place a release is built or first verified; it does
   not mean it is deprecated, and no change is made to the live installation by this decision.
2. **Release artefacts are Linux container images for both `linux/arm64` and `linux/amd64`,** each built
   **natively** on a runner of its own architecture (no QEMU emulation) in CI, then published as one multi-arch
   image reference plus the release bundle. The Postgres operations image and the `runtime` image follow the same
   rule. The existing architecture statement of ADR-014 ("images selected for V0 must support both") is therefore
   enforced at release time, not only assumed.
3. **Transition to hosted CI.** Keep building the amd64 release locally with the Linux full gate
   until the repository is public and the owner approves release-workflow enablement.
   Hosted verification can run before that transition. The separate CI release workflow has its own spec.
4. **Live boundary: publishing needs explicit owner approval.** Pushing an image to a registry, creating or
   editing a GitHub Release, uploading a bundle, or enabling the release workflow is an external-publishing and
   new-external-service action under the AGENTS.md live boundary. Each publication (and the first enabling of the
   workflow) needs the owner's explicit approval, named in the PR or release record; the standing approval of
   D-093 does not cover it. Building artefacts in CI without publishing them is allowed once CI exists. This
   decision publishes nothing.
5. **Bundle and updater.** The release bundle format, `install.sh`, `update.sh` and the ADR-086 procedure keep
   their Linux x86_64 scope until a separate spec amends them for a multi-arch manifest. The bundle name
   `...-linux-amd64.tar.gz` and image names remain as built today.
6. **Platform verification.** Verified production platforms: Linux x86_64 (Dell, as today) and
   Linux arm64 once its image passes the Linux full gate. macOS is a development platform (ADR-094) and a later
   production profile (D-186, ADR-097), not a verified production platform.

## Consequences

- A release no longer depends on one host or on emulation; a missing arm64 or amd64 build blocks the release.
- CI introduces a build service, secrets for publishing and a supply-chain surface that need their own review;
  hence the approval step.
- ADR-092's "Linux x86_64 stays the verified production platform" sentence, README and `INSTALL.md` can reflect new verified platforms once they pass the Linux full gate.
- Rollback: keep building the amd64 bundle locally on the Dell host as ADR-039 describes; nothing is removed.
