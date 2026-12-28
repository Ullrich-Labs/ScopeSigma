# ScopeΣ v<version>

Release status: RELEASE / NOT A RELEASE (choose one). Record the full source revision
and exact bundle filename. For a signed release, publish the archive, its `.sha256`
file, its `.sha256.sig` signature and the bundle's `INSTALL.md`.

## Update impact (ADR-086 §10)

| Field | Release value |
|---|---|
| Minimum update source (`minimumUpdateFrom`) | `<version>`; name any required intermediate release |
| New migrations | `<count>`; list ordered tags and compare manifest hashes with the previous release |
| Migration reversal | New committed migrations require an operator-confirmed data restore; no automatic image rollback across them |
| PostgreSQL image change | `<previous reference>` → `<target reference>` or unchanged |
| PostgreSQL major change | No supported in-place major upgrade; state the major and any separate required procedure |
| New `.env` keys | Key names, safe defaults or commented placeholders; no credentials |
| Expected downtime | `<range>`; backup size, pending migrations and probe/start time assumptions |

Check that these facts agree with the manifest's ordered migrations, image references,
minimum source and `envDefaults`. Specify whether version skipping is supported and
which starting versions were actually tested. Reference update acceptance evidence.

## Changes

Describe observable changes and any compatibility limits.

## Operator procedure

Start with the [trusted publisher verification steps](../../scripts/release/INSTALL.md#verify-and-unpack-a-linux-release).
Use the external verifier and independently confirmed publisher fingerprint to
verify and unpack the selected release. Follow the
[fresh install](../../scripts/release/INSTALL.md#install) or
[update procedure](../../scripts/release/INSTALL.md#update-an-existing-release-installation)
from the same Bash session. For an update, take the checked backup and run
`update.sh` from the verified bundle directory. Read the plan before confirming.
Copy the verified backup dump and metadata to another device. Keep previous images.

For this release, state explicitly whether recovery subcommands are shipped.
Releases before v0.2.0 lack `restore`, `status` and `resume` (#99): for those, preserve
stopped/interrupted records and obtain an operator recovery decision. A committed migration failure stops
the app; acceptance failures require roll-forward recovery. Never advise an automatic
restore or image rollback across a committed migration.

## Verification and known limitations

Name the tested source/target revisions and platform, upgrade/rollback scenarios,
remaining limitations and links to evidence. Do not claim untested platforms.
