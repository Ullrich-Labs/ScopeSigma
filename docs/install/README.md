# Install ScopeΣ

For a signed Linux bundle, start with the external verifier and pinned publisher
key before installing or updating. Use the verifier revision confirmed by the
publisher. [Verification steps](../../scripts/release/INSTALL.md#verify-and-unpack-a-linux-release) ·
[Verifier source](../../scripts/release/verify-release-bundle.sh)

Earlier releases that predate signing have their original guides on their
release pages.

The installation manual is published as HTML and PDF in the [manual library](../manuals/index.html):
[which guide do I need (HTML)](../manuals/install.html) · [PDF](../manuals/install.pdf).

| Machine | Guide (maintained source) | Reading copies |
|---|---|---|
| Linux server (release bundle) | [scripts/release/INSTALL.md](../../scripts/release/INSTALL.md), shipped in the bundle | [HTML](../manuals/install-linux.html) · [PDF](../manuals/install-linux.pdf) |
| Windows PC, local use or testing (**NOT VERIFIED**, #223) | [WINDOWS.md](WINDOWS.md) | [HTML](../manuals/install-windows.html) · [PDF](../manuals/install-windows.pdf) |

macOS is unverified and has no guide. Linux from source, WSL2, unattended setup, advanced settings and
update recovery are in the [self-hosting reference](../operations/SELF_HOSTING_REFERENCE.md). Rebuild the
reading copies with [`docs/manuals/build.py`](../manuals/README.md) after editing a guide.

> [!WARNING]
> ScopeΣ has no login. Use it only on a trusted network and keep it off the public internet.
> [Security model](../11_OPERATIONS_BACKUP_AND_SECURITY.md#security-model-and-self-hosting)
