# How a release gets built and published

## Before the release workflow transition

Build the Linux amd64 bundle locally until the repository is public and the owner
approves enabling the separate release workflow. Hosted verification can run
before that transition. Run the full gate on Linux for the exact
release or release-candidate tag. The Linux full gate is the release authority.
A failed run blocks release. The existing Linux x86_64 installation and update
procedure applies.

## Multi-architecture release target

The owner accepted [D-185](../adr/ADR-096-secondary-dell-target-and-multi-arch-release.md)
on 2026-11-23. The hosted verification preview builds and tests with synthetic
data on disposable runners. The release workflow requires its own implementation
spec and explicit owner approval to enable.

1. Verify the release revision with the Linux full gate. Run it on release and
   release-candidate tags and before each major release, meaning each change to
   the `0.y` part of the version.
2. Build the application runtime and PostgreSQL operations images separately for
   `linux/amd64` and `linux/arm64`, each on a Linux runner of its own CPU
   architecture. Both builds are required. Linux arm64 gains verified status
   when its image passes the Linux full gate.
3. After approval, publish the two architecture variants under one image
   reference. Docker selects the variant for the target CPU. The existing
   downloadable bundle, installer, and updater stay Linux amd64 until a separate
   specification extends them.

Both image variants run Linux. The existing Linux deployment remains supported.
A native macOS production profile would require its own specification and
owner acceptance.

## Owner approval

First enabling the release workflow and each publication cross the live boundary.
Both require explicit owner approval recorded in the PR or release record.
Publication includes pushing images to a registry, creating or editing a
GitHub Release, and uploading a bundle. CI can build artifacts without publishing them once CI exists. The
pilot, V0 release, and new external services retain their own approval gates.

See the [CI split](CI_SPLIT.md) and the [CI design](../operations/CI_DESIGN.md)
for where the checks and builds run.
