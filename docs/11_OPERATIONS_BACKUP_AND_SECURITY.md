# 11 — Operations, Backup, and Security

## D-192 copy provenance migration

Migration `0028_scope_item_copy_provenance.sql` adds an immutable row for each
copied item. Its source project, scope item, revision, sequence, code and name
are preserved even after the source is purged. Full database backups preserve
the provenance. Target purge includes these rows in its counted deletion.

Apply the migration through the normal release procedure. Role provisioning grants
the application SELECT and INSERT on the provenance table. An estimate copied from
a retired calculator or lookup version keeps its exact stored evidence. The
database accepts that historical reference for the first copied revision after
checking the source evidence.

Use a runtime and database with matching backup schema and purge count contracts.
An image-only rollback to the pre-0028 runtime leaves its backup and purge checks
incompatible with 0028. Restore the pre-deploy backup if rollback must also restore
those operations.
No new installation settings are needed for unprotected local mode.

## D-192 template settings migration

Migration `0030_project_template_revisions.sql` adds immutable project setting
revisions. Existing projects start as ordinary projects. The application role
can read and insert template revisions. Whole-project purge counts and deletes
them, and full database backups preserve them. The integrity audit checks each
revision’s sequence, Change Set and audit record. Project transfer omits
template settings and access grants.

Use the normal backup-first release procedure. The database and runtime must
agree on the backup schema and purge counts. An image-only rollback to a
pre-0030 signed-in runtime also removes implicit template read access. Follow
the recorded rollback and restore procedure for a matching schema and runtime.

## D-168 actual-effort migration

Migration `0020_luxuriant_falcon.sql` (#155) only adds the nullable column
`scope_item_revisions.actual_effort_hours` and two check constraints; no existing row is rewritten. Backups,
restores and project export carry the value. An image-only rollback to a pre-0020 image keeps working because older
code ignores the column, but values recorded after the deploy are not shown or exported until a 0020 image runs
again; a pre-0020 export cannot carry them (format 1.2 is needed).

## D-166 configured-calculator migration and grants

Migration `0019_configured_calculators.sql` adds global definition/draft metadata and append-only
attributable definition events. It extends publication protection and the application role's bounded
draft-update grants; it does not rewrite existing estimates or baselines. Full-installation backups
include these records, and recovery verifies them. Project transfer cannot carry configured definitions.
After configured methods are used, keep runtime/operations images that understand their pinned engine
and definitions. A pre-0019 image is not a supported image-only rollback; use a matching recorded
backup/runtime through the approved recovery procedure. Coordinate release/update manifests with #68.

## D-113 vocabulary migration and grants

Migration `0016_vocabulary_revisions.sql` backfills immutable original labels, introduces
three revision tables and replaces stable-row immutability with guarded revision mirrors.
The application role receives SELECT/INSERT on the revision tables and column-level UPDATE
only on display mirrors, lifecycle and current revision pointers. Keys, categories, originals,
revision UPDATE/DELETE and ordinary hard deletion stay prohibited. The hidden-project purge
function counts and deletes vocabulary revisions in the same statement as their stable rows.
Recovery role provisioning also supports historical dumps before forward migration.

Deploy from the pre-deploy backup procedure: image rollback past this migration is unsupported;
restore the pre-deploy backup to recover. No live deployment is performed by the W3-11 worker.

## V0 operating model

V0 is a local or tightly controlled pilot application. It is not an authenticated production system.

It may technically support several concurrent browsers because data is stored in PostgreSQL and project commits are serialized. However, local identity attribution is unverified and provides no authorization.


<a id="sign-in-configuration-599"></a>
## Sign-in configuration

The pilot and local Compose services set `SCOPESIGMA_SIGN_IN=unprotected-local` when
the deployment environment provides no value. Keep the live installation in this
mode until the approved #602 cutover. Local checks cover an anonymous `GET /`, a
404 from `GET /api/auth/sign-in`, and a baseline preflight with local actor headers.

The application requires an explicit mode. In `unprotected-local`, all reachable
clients can read project data and any named browser profile can submit writes.
The application refuses this mode if any Entra setting or public origin is present.
Entra mode stays closed if Microsoft sign-in is unavailable.

### Project access grants (#600)

Migration 0027 creates empty project and System admin grant tables. New projects,
imports and tour practice projects assign the signed-in creator as Owner in the
creation transaction. Migration 0029 adds a nullable directory UPN and indexes
for matching invitations. Use the cutover command below to assign initial grants
to existing projects during #602.

| Role | Entra access |
| --- | --- |
| Viewer | Read granted projects and export their data |
| Editor | Viewer access, project changes and baseline creation |
| Owner | Editor access, grant management and project visibility changes |
| System admin | Manage people and project access in Admin, read installation diagnosis events and download full backups. Purge also requires the install-time password. |

Both `POST /api/projects/[projectId]/copy/preview` and `POST /api/projects/[projectId]/copy/commit`
require Editor or Owner access on the destination and at least Viewer access on the source.
A hidden source and a source without a grant receive the same 404 as a missing source.
Copy commit rechecks destination and source access under the destination project lock before
looking up the request receipt.

The **Admin** page lists Entra accounts and project access. Use **Manage access**
to grant a signed-in account the Owner role before removing another Owner. At
least one active Owner is required for each project that has one. The web interface
also preserves at least one System admin. A System admin needs an explicit project
grant to read its content. Full backups contain access grants. Portable project
files omit them. Administrative purge counts and removes all grants belonging to the
project in either sign-in mode. In Entra mode it rechecks the acting
System admin's grant after taking the project lock.

Invitation activation waits up to three seconds per sign-in. Invitations left
pending by contention are checked again at the next sign-in. If an email or UPN
matches multiple directory accounts, the invitation remains pending until the
directory contact resolves the duplicate or an Owner or System admin revokes it.
The diagnosis log records these ambiguous matches only while verbose logging is
enabled.

### Entra setup for the later #602 cutover

1. Register a single-tenant Web application. Configure the HTTPS callback as
   `<public origin>/api/auth/callback/microsoft-entra-id` and front-channel logout as
   `<public origin>/signed-out`. The app requests `openid profile email`. The IT
   registration also includes delegated `offline_access` and `User.Read`. Sign-in
   uses neither of those permissions.
2. Ask IT to include the optional ID token claims `email`, `acct` (tenant member or
   guest), and `sid` (front-channel session identifier). Email falls back to the UPN
   when missing. Do not use this claim as proof of mailbox control.
3. Set `SCOPESIGMA_SIGN_IN=entra`, `SCOPESIGMA_ENTRA_TENANT_ID`,
   `SCOPESIGMA_ENTRA_CLIENT_ID`, `SCOPESIGMA_ENTRA_CLIENT_SECRET`, and
   `SCOPESIGMA_PUBLIC_ORIGIN` in the private installation environment. The origin
   contains scheme, host, and optional port. Add the public hostname to
   `SCOPESIGMA_ALLOWED_HOSTS` and retain the loopback healthcheck host. Preserve the
   public Host header at the HTTPS proxy. Configure access logs to omit queries on
   the callback and logout landing routes.
4. Keep `SCOPESIGMA_ENTRA_ALLOW_GUESTS` unset or `false` to block guest sign-in.
   The app treats an account as a guest if `acct=1`, if `upn`,
   `preferred_username`, or `email` contains `#EXT#` (case-insensitive), or if a
   present `idp` claim differs from the token issuer. Missing `acct` alone
   does not block sign-in.
   `true` allows guest sign-in. The `SCOPESIGMA_ENTRA_AUTHORITY` override accepts
   HTTP loopback only for the mock provider and is unset for Entra.
5. Record the client secret expiration date (UTC) in the private installation
   record for this section. **Expiry date** pending IT registration at #602.
   Keep the credential itself only in the runtime environment.

Entra project access requires both a session and a project grant. Sessions expire
after four hours idle or twelve hours from sign-in. Full database backups contain
the session rows and token hashes as of the snapshot. A cutover recovery procedure
must account for sessions whose revocation happened after the restored snapshot.

### Go-live cutover (#602)

1. Take and verify the pre-cutover backup. Configure Entra and deploy the
   approved revision.
2. Have the nominated operator sign in with Microsoft once. The workspace
   initially says **No projects are shared with you yet.**
3. In the operations environment that targets the installation database, set
   `LOCAL_ACTOR_ID` and `LOCAL_ACTOR_NAME` for the operator attribution. The
   Compose `operations` service needs these variables and the installation's
   sign-in and allowed-host variables passed by name with `docker compose run -e`.
   Run the dry run with the nominated account's sign-in address or UPN, then
   apply the same plan.

   ```sh
   pnpm access:cutover -- --admin-email '<sign-in address>'
   pnpm access:cutover -- --admin-email '<sign-in address>' --apply
   ```

   The plan lists how many projects need an Owner and how many already have one.
   Apply grants System admin and assigns Owner to every ownerless project,
   including Hidden and Archived projects. It leaves earlier revisions, Change
   Sets, baselines and their attribution intact. If apply lists failed project
   IDs, rerun it. A successful repeat reports zero added grants.
4. Confirm the operator can open the projects and **Admin**, a signed-in user
   without a grant receives 404 on a project read, and the cutover reports zero
   projects without an Owner. Follow the release recovery procedure if a probe
   fails. After cutover, rollback must retain sign-in enforcement.

If the installation loses System admin access, use the same operations
environment and explicit operator identity. Resolve the account by email or UPN
after it has signed in at least once.

```sh
pnpm access:admin -- --grant --email '<sign-in address>'
pnpm access:admin -- --revoke --email '<sign-in address>'
```

These commands require Entra mode. The operator recovery command can revoke the
last System admin.

## Local deploy (any Docker host)

See the [installation page](install/README.md) for the Windows guide and the
[self-hosting reference](operations/SELF_HOSTING_REFERENCE.md#docker-setup)
for local testing on Linux. Windows local deployment is **NOT VERIFIED**
until the owner's Windows test passes.

## Local identity

D-097 / ADR-044 requires a named browser-local profile before Edit. Every HTTP
write supplies explicit valid actor key/name headers; missing or invalid attribution
returns HTTP 400 with no server default fallback. Optional email and initials remain
browser-local. CLI project creation/import retain their CLI-only actor environment
inputs; the HTTP runtime ignores those settings.

It must not claim to have read the authenticated operating-system identity of a remote browser user.

Every revision, Change Set, baseline, and audit event stores:

```text
actor ID/name
actor_assurance = LOCAL_UNVERIFIED
```

The UI shows the recorded local name and omits assurance labels (D-097). Stored
assurance remains unchanged; local names confer no permissions or authentication.

Microsoft Entra ID becomes mandatory before:

- production use;
- external/customer access;
- authorization by role/project;
- treating attribution as trustworthy;
- exposing sensitive data beyond a controlled internal network.

## Private Tailscale access (D-129)

The owner-approved additional endpoint is
`https://<tailnet-host>` ([ADR-069](adr/ADR-069-private-tailscale-access.md)).
On `production-host`, `tailscale serve status` must show a **tailnet-only** HTTPS
proxy to `http://127.0.0.1:3000`. Configure persistence with
`sudo tailscale serve --bg http://127.0.0.1:3000`; do not enable Funnel.
Tailscale may require owner consent to enable tailnet HTTPS certificates.

The live `SCOPESIGMA_ALLOWED_HOSTS` must retain its existing entries and include
the exact `<tailnet-host>` hostname (no scheme, path, port or
trailing dot). A `HOST_REJECTED` response means a request reached the application
but its Host is not approved. Editing `.env` alone or running `docker compose
restart` does not update the container environment: use the reviewed configuration
change procedure in ADR-069, recreating only `pilot` on the same recorded image.
Keep the existing LAN Caddy route and loopback binding.

Restrict tailnet access rules to the intended users/devices. Admission grants the
same all-project reads, attributed writes and backup access as trusted LAN access;
browser-local profiles do not provide authentication or project permissions.
After a configuration change, run D-116/D-117 and check the private HTTPS health
endpoint, Projects page/assets and a same-origin rejected write. Also verify from
a separate connected device: host-side checks alone do not prove its DNS or
tailnet access policy. A new hostname is a different browser origin, so its local
profile and preferences are separate from those saved at the LAN hostname.

## Database provisioning

Use the checked-in Docker Compose project on the approved Dell Linux host (D-079 /
ADR-039) for production. Local source-checkout deploys use the separate
D-171 / [ADR-092](adr/ADR-092-local-deploy-on-any-docker-host.md) path below.
PostgreSQL is available
only on the internal Compose network by default; browsers reach only the
loopback-bound application port, on the live host through the reviewed Caddy route. Compose supplies `DATABASE_URL` to the application
and migration containers.

Do not maintain parallel native-Node, native-PostgreSQL, or Podman runbooks for V0.
Application behavior remains independent of Docker APIs so the image can later run on
another OCI-compatible deployment platform without changing the domain core.

PostgreSQL 19 is the minimum supported major version for this revision. Compose
uses `scopesigma_postgres19_data` for the working database and
`scopesigma_recovery_postgres19_data` for recovery. The #474 live cutover applied
the existing migrations to an empty PG19 working volume. The owner accepted the empty UI at cutover and
then had the detached PG18 volume, its cutover backup and the PG18 image tags purged (2026-11-20). There is no PG18 rollback.
Rollout record

An initialized PostgreSQL volume keeps its existing owner password: changing
`POSTGRES_PASSWORD` does not rotate it. Preserve that working value on existing
installs unless performing a deliberate private owner-password rotation. **Any
`docker compose run` or `up` without `--no-deps` can recreate postgres when its
configuration changes.** Keep dependencies untouched during credential updates.

Every non-local install requires private random owner, application and purge
passwords. Repository and Compose passwords are published local-development
defaults. For a **fresh install only**, before initializing a volume, append a
missing owner assignment in a private shell with tracing disabled:

```bash
umask 077
touch .env
chmod 600 .env
if [ -s .env ] && [ -n "$(tail -c 1 .env)" ]; then
  printf '\n' >> .env
fi
if ! grep -q '^[[:space:]]*POSTGRES_PASSWORD=' .env; then
  printf 'POSTGRES_PASSWORD=%s\n' "$(openssl rand -hex 32)" >> .env
fi
```

For **existing or fresh installs**, append only the missing application and purge
assignments. On an existing install, keep the owner assignment unchanged:

```bash
umask 077
touch .env
chmod 600 .env
if [ -s .env ] && [ -n "$(tail -c 1 .env)" ]; then
  printf '\n' >> .env
fi
if ! grep -q '^[[:space:]]*APP_DB_PASSWORD=' .env; then
  printf 'APP_DB_PASSWORD=%s\n' "$(openssl rand -hex 32)" >> .env
fi
if ! grep -q '^[[:space:]]*PURGE_DB_PASSWORD=' .env; then
  printf 'PURGE_DB_PASSWORD=%s\n' "$(openssl rand -hex 32)" >> .env
fi
```

The duplicate checks leave existing assignments alone; privately replace any
published defaults already present. Do not append duplicate keys or print `.env`.
On an existing install, take the required verified backup, then run the reviewed
migration image **before** recreating pilot: migrate rotates both application and
purge role passwords. Use the configured project/overrides and prepared images:

```text
docker compose run --rm --no-deps --pull never migrate
docker compose up -d --no-deps --no-build --pull never pilot
```

The migration job still starts with `pnpm db:migrate`; the standalone pilot starts
Node directly. Do not install packages or invoke pnpm inside the deployed pilot.
The shipped `runtime` (`pilot`) contains Node, PostgreSQL 19 clients, tar/gzip,
CA certificates, a shell and apt/dpkg, but no npm/npx, corepack, yarn/yarnpkg,
pnpm/pnpx (or their aliases), package-manager caches or curl. Its stripped rootfs
is flattened so removed tools are absent from every shipped layer. Its `/app` tree
is root-owned (directories 0755, files 0644, existing executable bits retained),
with no writable Next.js cache (`images.maximumDiskCacheSize: 0` keeps the image
optimizer from creating one); runtime writes use `/backups` (`BACKUP_DIRECTORY`,
node-owned in the image; bind mounts retain host ownership) or `/tmp` (1777).
Keep `BACKUP_DIRECTORY=/backups` configured: the development fallback under
`/app/reports/private/backups` is intentionally unwritable in this image. The pilot
healthcheck and any in-container HTTP diagnostics use Node `fetch`; run package
commands in `migrate`/`database-check` (migration image) or `operations`, not
`pilot`. The migration image keeps pnpm for `db:migrate` and `db:migrate:clean`,
but removes npm/npx, corepack, yarn and curl from its final filesystem; their
bytes remain in shared base layers. Development, quality and operations keep
their existing toolsets.

Fresh installs initialize postgres first with the private owner credentials.
Creating the first project (or importing a project) provisions the published built-in
calculator definitions under the creating actor. This is idempotent: later creations
and imports reuse the same definition IDs and preserve their publication attribution.
Migration, restore and purge-role provisioning refuse empty purge passwords and the
published purge password (including URL-encoded forms). Restore checks before
creating or changing a target. Empty passwords always fail.
For plain local development with the example credentials only, add
`compose.local.yaml` to `COMPOSE_FILE` as shown in `.env.example`; it explicitly sets
`SCOPESIGMA_ALLOW_LOCAL_DEFAULT_PASSWORDS=true` on migrate. The quality service also
sets this allowance for synthetic tests. Never include the local override or set
this allowance on pilot/Dell deployment paths. Isolated task environments generate a
random purge password and need no allowance. Migration URLs must put credentials in URL
userinfo; `user` and `password` query parameters, including empty values, are refused
before any migration.

The migration job uses POSTGRES_USER provisioning credentials. It provisions a distinct
APP_DB_USER and supplies that non-owner role to app DATABASE_URL. App grants are an
explicit audited INSERT list plus UPDATE only on current pointers, project sequence,
and publication columns. It has no DELETE, TRUNCATE, schema creation, database creation,
role membership, revision rewrite, or internal baseline-seal privilege. D-103 adds UPDATE on `projects.hidden`; D-107 / [ADR-053](adr/ADR-053-install-time-admin-password-and-purge-login.md)
reserves purge-function EXECUTE for the dedicated `PURGE_DB_USER` login. The migrate
service provisions it with `PURGE_DB_PASSWORD`; the next migrate also updates an
existing role’s password to this value (except the recovery preserve-existing-role
path, which deliberately verifies rather than rotates credentials). It has CONNECT, public schema USAGE,
and EXECUTE on that function only, with no table/sequence privileges, administrative
attributes or memberships. Only app/pilot receive `PURGE_DATABASE_URL`; ordinary
application queries retain the restricted application pool. Re-provision
grants after additive migrations. Do not give application credentials database ownership.
The quality suite proves both permitted service workflows and denied SQL operations.

Before a deliberate real-project import, the technical owner records the backup
location, frequency, maximum acceptable loss, and restore responsibility. M7 provides
the container pg_dump/restore procedure in [RECOVERY_RUNBOOK.md](operations/RECOVERY_RUNBOOK.md).
The local recovery proof and remaining operating decisions are recorded in
M7_RELEASE_ACCEPTANCE.md. Until the operating arrangement
is agreed, Excel remains the fallback source and no project may rely solely on the
pilot database. Docker volumes and parity reports do not satisfy recovery acceptance.

Subsequent bounded operating decision: the user approved Policy A, appointed
themselves backup/recovery owner and deferred independent storage under D-065 /
[ADR-032](adr/ADR-032-interim-local-backups-and-owner.md). Local/downloaded database
artifacts are the interim arrangement; the independent-storage requirement remains
deferred and device-loss protection is not established. Preserve fallback sources.
The requested browser backup control is governed by ADR-033 and does not approve
pilot launch or final release automatically.

## New server installation

Ticket #5 provides a separate fresh-server path: a self-contained Linux amd64 bundle,
with PostgreSQL plus prebuilt runtime, migration and operations images. It leaves the
Dell deployment procedure, live Compose project and images unchanged. This path installs
a tagged release (current release: [v0.8.4](releases/v0.8.4.md)) on one Linux host,
plain HTTP inside a trusted network, without login or permissions. Backups remain
the operator's responsibility. For an existing v0.3.0 installation, see the
[one-time v0.4.0 cutover](operations/SELF_HOSTING_REFERENCE.md#cutover-from-v030).

A version bump changes `RELEASE_LABEL` in `src/shared/about-format.ts` and `package.json`
(a unit test keeps them equal), the current-release mentions in the docs (README text and its static release badge, `docs/PRODUCT.md`,
this section, the UI spec example, `INSTALL.md`, the operator-testing guide), and adds
`docs/releases/v<version>.md` from the [release notes template](operations/RELEASE_NOTES_TEMPLATE.md).
Update the root [change log](../CHANGELOG.md) in the same task; retain historical release references.

From a clean checkout at the exact release tag, the release operator sets the
key path from the private release record and runs:

```bash
TAG=vX.Y.Z
SCOPESIGMA_RELEASE_SIGNING_KEY=/path/to/private/publisher-key.pem \
  scripts/build-release-bundle.sh "$TAG" --out "$HOME/scopesigma-bundles"
```

The named tag must exist and point at HEAD; tracked and untracked changes cause a
refusal. On shared development hosts wrap the build in the existing gate lock:
`flock -w 7200 <operator-home>/tmp/scopesigma-gate.lock scripts/build-release-bundle.sh ...`.
For isolated proof only, `--allow-untagged <label>` accepts local changes, records
`sourceDirty`, and writes **NOT-A-RELEASE** in the filename / **NOT A RELEASE** in the
manifest. Such an archive is never a release. Output defaults outside the checkout;
`--out` must also be outside it. No registry is used to publish images. After `docker save`
the builder removes the `scopesigma-release-*` image references it created in that run (also
when the build fails), so repeated test builds do not pile up in the build host's Docker store;
`--keep-images` keeps them, for example to run the images locally before shipping. The builder refuses to start when an image reference it would create already exists, so it never reuses or removes an image from an earlier run.

The builder uses an allowlisted input context, compiles the required tooling commands
and flattens those images: repository source, reports, credentials, `.env` and project
data do not enter shipped layers. Release tooling retains only the production dependency
closure after bundling; external imports must be declared production dependencies.
The operations image includes Node’s licence at `/usr/local/LICENSE`. The runtime
disables image optimisation and excludes sharp/libvips; `pnpm build` rejects their
paths in standalone output. The archive contains `images.tar` (including
PostgreSQL), `compose.yaml`, `install.sh`, `update.sh`, `update-support.mjs`, `release-common.sh`, `INSTALL.md`, the licence files `LICENSE` and
`LICENSING.md` (also at `/app` in runtime, migration and operations release images), `manifest.json` (full revision,
formatVersion 2, semantic version, build timestamp, source state/input digest, image IDs/digests,
ordered migration hashes/count, minimum update source, known sources, environment defaults and sorted file list),
and `SHA256SUMS`. The same manifest list drives checksum generation and installer validation.
The installer writes an atomic, mode-600 `installation.json` after probes pass, recording
version, revision, project, compose/manifest hashes and timestamps without secrets or hostname.
`--allow-untagged` builds accept `--test-version <semver>`; otherwise their version is null.
For a v1 installation, known-source metadata comes from the verified archived v0.1.0
bundle (see `scripts/release/update-sources.json`). For a v2 installation such as
v0.4.0, the updater verifies the installed manifest and its installation record.
rc.1 is unsupported. The internal checksums check the extracted bundle. The
signed outer checksum authenticates the downloaded archive before extraction.
The [third-party software and corresponding source section](../THIRD_PARTY_NOTICES.md#third-party-software-and-corresponding-source)
lists the pinned base images, upstream source locations and three-year source offer.

When bumping a base image, change its tag and digest together everywhere it is used,
update the source-offer section in `THIRD_PARTY_NOTICES.md` and run `pnpm notices:generate`, and re-resolve the index
with `docker buildx imagetools inspect`. The normal unit gate rejects unpinned external
references and checks that the Dockerfile's literal Node tag agrees with `NODE_VERSION`
and the approved tag/digest pair in `src/verification/base-image-pins.test.ts`;
update that pair after verifying the new digest.
Changing the PostgreSQL `image:` string in `compose.yaml` changes the service config,
so the deployer should plan for `docker compose up` to recreate (restart) the PostgreSQL
container even when the image content is identical.

Attach all four assets to a signed [GitHub release](https://github.com/Ullrich-Labs/ScopeSigma/releases/latest):

| File | Purpose |
|---|---|
| `scopesigma-<label>-linux-amd64.tar.gz` | The Linux release bundle |
| `scopesigma-<label>-linux-amd64.tar.gz.sha256` | Checksum of the bundle, written next to it by the builder |
| `scopesigma-<label>-linux-amd64.tar.gz.sha256.sig` | Detached OpenSSL signature of the exact checksum file |
| `INSTALL.md` | The installation guide, also inside the bundle |

Build tools are Linux amd64, Bash, Git, Docker/buildx, Python 3, OpenSSL and GNU archive utilities.

For publisher verification, installation and everyday operation,
follow the [Linux installation guide](../scripts/release/INSTALL.md).
See the [self-hosting reference](operations/SELF_HOSTING_REFERENCE.md#unattended-installation)
for unattended flags and [update and recovery](operations/SELF_HOSTING_REFERENCE.md#update-and-recovery)
for operational details.

The generated configuration is private (directory 700, `.env` 600). PostgreSQL is
initialised with a private random owner password; the migration job applies the schema
then provisions the distinct restricted application and purge roles with independent
random passwords. Optional demo seeding uses the restricted application connection.
The application starts only afterwards. The exact Host allowlist contains the chosen
hostname **without a port**, as required by D-129/ADR-035; the published port is configured
separately. Healthchecks send that Host rather than adding aliases. Default binding is
all IPv4 interfaces for this explicit trusted-LAN path, with `--bind-address 127.0.0.1`
for loopback. No DNS, firewall, TLS or Dell/Caddy configuration is changed.

Readiness, About revision, migration count and a wrong-Host `403 HOST_REJECTED` are
asserted. A failed step/probe stops this installation while preserving its data and
printing the logs command. A second run refuses an existing directory, project,
network or volumes; there is no destructive or upgrade option. Named volumes hold
the database and backups. Use the shipped operations image for `pnpm db:backup` and
private `pnpm admin:password hash` (ADR-053); see the guide to copy the dump/metadata
pair to protected independent storage, enable admin and manually uninstall.
The optional bug-report URL is a commented placeholder; no token is needed.

### Release signing key custody

The owner generates a passphrase-protected RSA-3072 key on the trusted signing
host. Use a new directory outside all checkouts, the build output and shared
storage. These commands prompt for the passphrase and write the key only to the
selected directory.

```bash
umask 077
KEY_DIR=/path/to/new/private/signing-directory
mkdir -m 700 -- "$KEY_DIR" &&
  openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -aes-256-cbc \
    -out "$KEY_DIR/publisher-key.pem" &&
  openssl pkey -in "$KEY_DIR/publisher-key.pem" -pubout -out "$KEY_DIR/publisher.pem"
```

Compute the SHA-256 fingerprint of the public key in its canonical DER format:

```bash
(set -o pipefail; openssl pkey -pubin -in "$KEY_DIR/publisher.pem" -outform DER | sha256sum)
```

Record the 64 lowercase hex characters in the private release record. The
initial publisher fingerprint is `REPLACE_WITH_TRUSTED_SHA256_FINGERPRINT`.
Before the first signed release, the owner distributes the real fingerprint
and identifies the trusted verifier revision through an independently verified
channel, such as an in-person handoff or a known organisation contact.
Provide `publisher.pem` and the standalone verifier through that trusted source.
Operators retain their confirmed fingerprint outside the release download.

Restrict the private key to the release operator, with file mode 600 and
directory mode 700. Keep the passphrase in owner-controlled storage separate
from the encrypted key. Store an encrypted backup of the key in protected
owner-controlled storage and confirm that a restored copy yields the recorded
public fingerprint. Keep private keys and passphrases out of source, build
contexts, bundles, release assets, environment files, logs and shell history.
Configure only the key path for the release command. OpenSSL prompts for the
passphrase at signing time.

The builder stops on a missing key or signing failure. Before publishing,
run the [operator verification procedure](../scripts/release/INSTALL.md#verify-and-unpack-a-linux-release)
against the staged asset set and the independently recorded fingerprint.
Upload the archive, checksum and signature together, after publication approval.

For replacement, generate a new key in a new private directory, verify its
backup and distribute the new fingerprint through the same independent channel.
Tell operators which earlier releases retain the old pin and which release
first uses the new one. If a key is lost or suspected compromised, stop
publication with it, notify operators through that channel, and tell them
which previously signed releases they should still trust. Resume only after
they have a way to confirm the replacement fingerprint.

## Release installation updates (ADR-086)

For an installed offline bundle, first
[verify the target release](../scripts/release/INSTALL.md#verify-and-unpack-a-linux-release)
with the trusted verifier and publisher fingerprint. Then follow the
[update procedure](../scripts/release/INSTALL.md#update-an-existing-release-installation)
to take a backup and run the verified bundle's `./update.sh --install-dir <directory>`
(`--yes` accepts its displayed plan).
This path is separate from the Dell D-080 deployment procedure; it must never be run
against the served source checkout.

Preflight takes the installation lock and checks the exact bundle file allowlist and
checksums, installed/live identity, version precedence and minimum source, migration
prefix, PostgreSQL major and D-116 configuration/image identity, stack health, disk
space and previous restore tooling. The minimum initial source is v0.1.0; unknown v1
revisions, failed v2 installs without `installation.json`, edited Compose files and
PostgreSQL major changes are refused. Version skipping is supported above the target's
minimum. Target images loaded during preflight stay in the Docker store on refusal.

For a PostgreSQL 19 bundle and an existing PostgreSQL 18 installation, follow
the [fresh install procedure](../scripts/release/INSTALL.md#install). Choose a
new installation directory and an unused port, and pass a distinct
`--project-name` to `install.sh` so the installer creates a separate named
volume. Keep the PostgreSQL 18 installation and volume intact.

The stopped app drains both application and purge connections before the source
snapshot and mandatory backup with the old operations image. The verified dump and
metadata copy, previous/target files and atomic step journal live under the private
`updates/<update-id>/` directory. ACL snapshots include roles, memberships and database,
schema, relation, column, sequence, function and default privileges. Existing `.env`
lines remain byte-identical; only missing keys are appended. The target migration and
role verification run before an unpublished probe app checks identity and data
continuity. `ACCEPTED` precedes publication and final probes.

A failed attempt rereads schema and grants: unchanged schema/grants allow verified
image rollback; changed grants first require the previous provisioner and exact
source privileges. Any committed new migration stops for an operator decision
(`STOPPED_NEEDS_DECISION`); any unknown database dimension stops all application images
(`STOPPED_UNKNOWN_STATE`). Every STOPPED_* outcome removes the app container: never run `compose start` or `compose up` for the app; preserve the record/backup and obtain an operator recovery decision. Early stop/drain/snapshot and backup failures restart/probe the old app only after source schema/grants are verified. After acceptance,
recovery is roll-forward only. There is no automatic restore. Incomplete/stopped records
block another update. `status` is read-only; `resume` continues an interrupted update
with step-dependent file admission. `resume --rollback` applies those failure rules.
An unaccepted migrated/stopped update may use a separately typed, verified `restore <id>`;
the previous operations image restores into a fresh database before preserving the failed
database and promoting the verified one. Interrupted renames resume from recorded database
identities. See [release installation recovery](operations/RECOVERY_RUNBOOK.md#recover-a-release-installation-update),
including manual removal of preserved databases after operator verification.

The mode-600 update record and `update-history.jsonl` contain no credentials. Copy the
verified backup pair to another device yourself. Keep current/previous images; the
printed older-image removal command is advisory and is never executed. Release notes
must use [the update-impact template](operations/RELEASE_NOTES_TEMPLATE.md). Test bundles
and failure hooks require both `NOT A RELEASE` and `--allow-test-bundle`; test migration
injection is available only in a temporary builder context with `--allow-untagged`.

## Staffing evidence mount removed (D-209)

Staffing is calculated from each project's own work packages
([ADR-110](adr/ADR-110-calculated-staffing-view.md)). The app no longer reads
`STAFFING_EVIDENCE_PATH`, and the release and isolated Compose files no longer mount
`STAFFING_EVIDENCE_DIR` or declare the `staffing-evidence` volume. No operator action is
needed on update: a leftover `STAFFING_EVIDENCE_DIR` line in `.env` is ignored and may be
deleted, and the empty `<project>_staffing-evidence` volume of earlier releases may be
removed with `docker volume rm`. Evidence files stay wherever the operator kept them;
ScopeΣ does not delete them. UNIMA uses the calculated view.

## Served checkout guard marker

Each served checkout must have a local, untracked `.scopesigma-served-checkout`
file at its root. Until the old volumes are removed, the pre-cutover
`.scopedelta-served-checkout` also protects the served tree. During site setup, the orchestrator creates it **in each served
working tree**, before the marker-based guards are merged into use:

```bash
cd <served-checkout>
touch .scopesigma-served-checkout
git check-ignore -- .scopesigma-served-checkout
```

On the first rollout, the served revision may not yet contain the tracked ignore
rule. If `git check-ignore` fails, add `/.scopesigma-served-checkout` to the local
exclude file named by `git rev-parse --git-path info/exclude`, then repeat the
check before merging. Sharing an ignore rule does not create or share the marker.

The root marker is gitignored and excluded from Docker builds. Never commit it,
create it in task worktrees, or store this setting in shared Git configuration:
linked worktrees must not inherit the marker. Its contents are unused. The local deploy
scripts (including their down flags), isolated environment, task cleanup and load-test launcher refuse a marked tree. Restore
`prepare`, `drill` and `stop-inspection` refuse it too; `copy` stays available from
served tooling for the L-5 procedure, but refuses a medium inside any served tree.
Marker symlinks, including
dangling ones, conservatively protect the tree.

For additional protection, export `SCOPESIGMA_SERVED_CHECKOUTS` in the **host shell**
running the tools that use `scripts/lib/served-checkout.sh` (not the local deploy scripts,
which check only the root marker): a colon-separated list of absolute served-root paths, for
example `export SCOPESIGMA_SERVED_CHECKOUTS='/srv/site-a:/srv/site-b'`. Empty entries
are ignored; relative paths and line breaks are refused. Spaces are preserved;
colons cannot occur within a path. This is an additional refusal list, never an
exemption from the marker. Entries protect the root and descendants even without
a marker; symlink aliases and trailing slashes resolve to the same tree. Do not
put the override in `.env` (the guards do not source it). Keep concrete site paths
in private local configuration. The main-worktree, live-project and port guards
remain independent. A missing marker and absent override cannot identify a served
linked tree, so verify the marker at every deploy.

**Deploy checklist, before any live Compose command:** confirm the expected served
checkout from the private site record, then assert a regular, non-symlink marker;
stop if it is absent. This check does not create it:

```bash
{ test -f .scopesigma-served-checkout && test ! -L .scopesigma-served-checkout; } ||
{ test -f .scopedelta-served-checkout && test ! -L .scopedelta-served-checkout; } || {
  printf '%s\n' 'DEPLOY REFUSED: served-checkout marker missing or invalid.' >&2
  exit 1
}
```

For the one-time v0.4.0 transition, use the ordered
[served cutover runbook](operations/SCOPESIGMA_CUTOVER.md) before normal deploys.

## Recorded deploy scripts (#201)

The Dell deploy (D-080) runs the scripts in [`scripts/ops/deploy/`](../scripts/ops/deploy/) from the served checkout's
`main`, never copies from an earlier deploy's working directory. Each deployment record names the script revision used
(`scriptRevision`, from `script-revision.txt` in the evidence directory). The deploy executor still audits the run before
any live change: the script revision against the previous record, the inspected range path list, the hooks and the site
file.

| Script | Role |
|---|---|
| `build.sh --rev <sha> --evidence <dir>` | candidate images from a clean `git archive`, under the ship lock |
| `run.sh --keep-pg <tag> -- <deploy.sh arguments>` | Holds the ship lock, checks `gate-red`, forwards config-only and env-target arguments, and runs completion probes. Rolls back or verifies access shutdown on probe failure. Retains images on PASS. |
| `deploy.sh --rev <sha> --previous <sha> --evidence <dir> [--migration none\|crossable --expect-migrations <n>] [--release-label <l>] [--f14-count-limit <n>] [--env-target <file>] [--config-only] [--lock-held] [--dry-run]` | Checks image and revision identity, migration state and sign-in settings. Takes a backup and USB copy before switching. Keeps local smoke checks and verifies signed-out refusal in Entra mode. Config-only requires equal revisions and a private env target, and skips candidate image and migration work. |
| `rollback.sh --previous <sha> --evidence <dir> [--keep-operations] [--lock-held] [--recover] [--dry-run]` | Checks the deployed image and revision, migration compatibility and environment drift. Under the Entra latch, validates the recorded enforcing predecessor against the verified live runtime. If the target or verification fails, stops the app and verifies the shutdown. |
| `precheck.sh`, `probes.sh`, `retention.sh` | D-116, D-117 and D-118 below |
| `checks.py` | Sign-in validation, private snapshots and latch, mode-aware HTTP checks, backup, migration, and F-14 assertions |

For unprotected-local deploys, the `projects-unchanged` check requires the API project list and all existing field
values to match and records the names of any new top-level project fields in `deploy.out`.

**Site file.** Host-specific values (served-checkout path, site host, runtime URL, ship lock, compose override, USB
mount, label and directory, optional postgres image ID and trusted-proxies pattern, optional F-14 comparison settings)
live in a private file outside Git: `~/.config/scopesigma/deploy-site.env` (mode 600), or the path in
`SCOPESIGMA_DEPLOY_SITE_FILE`. Start from [`site.example.env`](../scripts/ops/deploy/site.example.env). It holds no
secrets. The scripts parse it as `KEY=VALUE` data, refuse unknown keys, and never source it. The
[F-14 comparison](#runtime-file-list-f-14) accepts an optional list and a count threshold. A one-off threshold can be
passed as `--f14-count-limit`.

**Disposable site.** The [isolated sign-in rehearsal](operations/SIGN_IN_GO_LIVE.md#isolated-rehearsal)
uses `SITE_KIND=disposable`, `SITE_IMAGE_PREFIX` and `SITE_PROXY_PORT` together
with a regular `.scopesigma-disposable-site` marker in the isolated checkout.
The deploy tooling refuses a mismatched mode and marker before Docker.
A disposable prefix must start with `scopesigma-dev-` and match the Compose
project, with its runtime images scoped to that prefix. The app and proxy
ports must be in 3400–3499 and the host must be loopback or a test hostname.
The site file, Compose override and latch must resolve inside the disposable
checkout's private evidence directory. The helper records the project, PostgreSQL
port and the scratch backup directory at init. Scratch backups use
`SITE_USB_MOUNT` and `SITE_USB_DIR` and must stay on the root filesystem or
`/tmp` tmpfs. The scripts render the selected override into a private
mode-600 Compose snapshot for each settings phase, outside all permitted bind
mounts. The guard checks images, database routes, service privileges, build
inputs, networks, volumes and bind sources. Each call verifies the bytes
and sends them to Compose over stdin with `-f -`. The ship lock protects
cleanup of abandoned snapshots, which evidence export excludes. The threat
model covers accidental access to production resources and writes from inside
containers. The rehearsal host operator account is trusted. Database services
use the project network, with a loopback-only host-networked pilot. The mock
reads claims through a read-only mount and writes to a separate settings mount. Disposable sites refuse a served-checkout marker. Production
refuses disposable settings and markers. Only disposable sites may set
`SITE_SIGN_IN_REHEARSAL=true` or use `--keep-pg none`.

**Per-deploy inputs.** The evidence directory holds `range-paths.txt` (the `git diff --name-only <previous> <rev>` list
the executor inspected; the run stops if it differs), `candidate-images.txt` from `build.sh`, and optional
release-specific checks as executables in `hooks/pre-backup.d/` (before the backup, for example image checks) and
`hooks/post-switch.d/` (after the switch, for example new probes). A hook is called as `<hook> <dir> <rev>`; a non-zero
exit rolls back. The evidence directory, hook directories and hook files must be owned by the operator, free of
symlinks at those entries, and writable only by the owner. Hooks are audited with the run and stay in the evidence directory.

**Migrations.** `--migration none` (default) requires `drizzle/` unchanged in the range and a byte-identical migrations
table. `--migration crossable --expect-migrations <n>` is for migrations image-only rollback can cross. Rollback keeps
the new operations image after a successful migration. If the migrate command fails, the scripts check the migrations
table before deciding which operations image to keep. When the table cannot be reconciled, the rollback records that
manual reconciliation is required. A migration image-only rollback cannot cross is outside these scripts. Follow
the [migration boundary](#post-deploy-host-probes-d-117).

**Entra access (D-193).** Use the [go-live runbook](operations/SIGN_IN_GO_LIVE.md)
and [rollback decision](adr/ADR-102-authorization-preserving-rollback.md). Put the complete proposed
environment in an operator-owned mode-600 file and pass `--env-target`. Only
approved sign-in keys may change. Keep `env-before`, `env-target`, `env-after`
and the private sign-in state with private deployment evidence. Record the
transition, state, last enforcing revision, key names, secret presence and
snapshot paths without values. Create a fresh private evidence directory before
writing `env-target` or redirecting `run.sh` output into it. Those writes happen
before the scripts can check for reuse, so the shell can truncate existing logs
or overwrite `env-target`, the approved input used to recover a cutover.
Build, deploy and its wrapper check for reuse before writing their own evidence,
including during dry runs. Before the switch, a failure leaves a
healthy matching Entra runtime running. After a passed deploy, a manual or
completion-probe rollback can restore the recorded enforcing predecessor if
the current images and environment still match the last verified runtime.
An interrupted first cutover recovers the approved Entra environment from
its private snapshots. Shutdown records the image IDs before removing the
stopped app container so it cannot start with its saved environment. If the
approved cutover inputs are missing or invalid, the script saves the old
environment in a private `env-quarantined` snapshot (numbered on repeat) and
leaves `.env` with a marker Compose rejects. Pause backups and every other
Compose command while `.env` is quarantined. `ACCESS SHUT DOWN` requires app container removal,
valid Entra settings and recorded revision and image IDs. Keep ingress closed and
deploy forward from that record. A same-revision repair can use `--config-only`
with an approved private `--env-target`, including a byte-identical copy of the
installed Entra settings when the pilot is stopped and the revision, image IDs
and environment fingerprint match the shutdown record. Each deploy attempt
gives the backup archive and verified copy a distinct name. Keep the copies
and checksums when retrying a revision.
For `ACCESS SHUTDOWN INCOMPLETE`,
keep the app stopped and report the missing verification before reopening access.
For a quarantined interrupted cutover, recover the original approved private
snapshots and retry `rollback.sh` to finish shutdown before deploying forward.
If the snapshots are permanently lost, keep ingress closed and obtain an owner
decision approving a hand-built Entra environment. Reconstruct the private
snapshots from that approved environment as described in the
[go-live recovery procedure](operations/SIGN_IN_GO_LIVE.md#recovering-a-quarantined-environment),
then retry `rollback.sh`. The real Compose marker component check passed
in the [isolated rehearsal](operations/SIGN_IN_GO_LIVE.md#isolated-rehearsal).
An operator can use `checks.py caddy-maintenance` after switching the proxy to
maintenance. It checks four paths for a Caddy 503 without Via or JSON.

**Complete run.** Before starting the served deploy with `run.sh`, run `scripts/gate.sh --base <revision> --full` in an
isolated worktree at the exact `--rev` or use `scripts/dev/wave/wave full-pass <revision>` to verify an existing direct
or D-163 carried full pass for that revision. A served deploy of a revision without qualifying
complete-run evidence, including config-only redeploys and revisions gated before this change,
is refused until `scripts/gate.sh --full` passes on that revision. If the latest status on the exact revision records
`full FAIL (complete)` from a failed `--full` verification, the deploy preflight opens or updates the same `gate-red` issue the nightly gate uses.
A missing status, failed lookup, or resource error still blocks the deploy without posting an issue. Dry runs
check the status without writing to GitHub. See `full-pass.txt` for the lookup outcome and
`gate-red-report.txt` for the issue link or reporting error. Rollbacks are exempt.

**Running and retrying.** Start `run.sh` detached (`setsid`/`nohup`, output to the evidence directory), so a tool
timeout or a closed session cannot interrupt it; INT, TERM and HUP during the live phase still roll back. A failed run
leaves its `dell-rollback-<previous>` tags. A later deploy reuses any matching
tags, including those retained after a config-only deploy, and refuses tags
whose image IDs differ from the runtime it is replacing.

**Refusals and time limits (#219).** `deploy.sh` refuses (`DEPLOY REFUSED: running scripts in <dir>, not the served
checkout's <dir>`) unless it runs from the served checkout's own `scripts/ops/deploy`, so `scriptRevision` names the
files that ran; an edited script there fails the clean-checkout check. Every script prints its usage line and exits 2
when a flag that needs a value has none. A missing postgres container stops Phase A with `postgres container not
found`, distinct from `postgres image differs`. The switch and rollback use a 300-second Compose health wait and
30-second HTTP requests. The wrapper gives the `gate-red` query 30 seconds plus a 5-second limit to terminate.
Deploy, rollback and retention verify the inherited ship lock or acquire it before proceeding. Unset exported Compose,
database, Docker endpoint and source overrides before running the scripts. They read Compose settings from the served
checkout's `.env` and reject duplicate keys. A rollback timeout is written to `rollback.log` and reported as `INCOMPLETE`.

**Dry run.** `deploy.sh --dry-run` (or `run.sh … -- … --dry-run`) runs the read-only preflight checks against the
live host, records evidence and prints the planned live steps.
Run `rollback.sh --dry-run` first for a manual rollback of a running deployment.
The rollback dry run leaves the runtime and access state untouched. It can
refresh records in the evidence directory, including `sign-in-state.json`,
`sign-in-db-evidence.txt` and `rollback-env-keys.txt`.
With the sign-in guard active, a wrong evidence directory or a missing rollback
image tag on the actual run shuts the app down. A quarantined environment
requires the recovery procedure above because rollback refuses a dry run in
that state.

**Recover an interrupted unprotected-local deploy (#232).** If the pilot is unreachable after an incomplete automatic
rollback, or it still serves the previous revision after an interrupted switch, use the original deploy evidence and its
full previous revision. Run from the served checkout. First check the plan under the ship lock:

```bash
scripts/ops/deploy/rollback.sh --previous "$PREVIOUS_REVISION" --evidence "$EVIDENCE_DIR" --recover --dry-run
```

If it passes, run the same command without `--dry-run`. Use `--keep-operations` in both commands after a crossable
migration has committed. Recovery compares the full live migration ledger with the recorded ledger for the selected state,
even when a summary snapshot exists. Recovery to the previous state requires `migrations-ledger-before.txt`, recorded by
every deployment. Recovery accepts an About connection failure or timeout with no
HTTP response and checks the revision when About returns HTTP 200. Curl exits 52 and 56 (empty reply or connection reset)
refuse recovery. Retry once the app has settled.
Recovery also checks the retained image IDs and source-only environment drift. It restores the recorded tags and
`.env`, runs the PostgreSQL precheck, starts the previous pilot and runs the rollback probes. If a guard refuses or verification fails, inspect
`result-rollback.txt` and `rollback.log` and reconcile against the original deploy evidence. For a latched sign-in
deployment, follow the [Entra go-live recovery procedure](operations/SIGN_IN_GO_LIVE.md#recovering-a-quarantined-environment).

**Shell rules** (the `9ea96c35` rollback of 2026-11-15 came from breaking them; [`lib.sh`](../scripts/ops/deploy/lib.sh)
states them): scripts run under `set -eE -o pipefail`; the ERR handler rolls back only in the top-level shell
(`$BASHPID == $$`) and at most once; an expected non-zero command (`diff`, `cmp`, `grep -q`) never runs unguarded inside
`$(...)` or a pipeline (capture its status with `status_of`, or write to a file first); no `producer | grep -q` (use
`output_contains`); after the trap is installed, explicit guards and INT/TERM/HUP stop through the rollback handler. The unit gate tests
these rules and the rollback path with Docker stubbed (`src/verification/deploy-scripts.test.ts`).

## Pre-deploy PostgreSQL check and host upgrades (D-116)

First complete the [served-checkout marker check](#served-checkout-guard-marker).

Run this read-only check in the served checkout **before the first live Compose command** of a
deploy, backup or maintenance step, and **again right before `migrate`/`up`** after `main` was
fast-forwarded and `.env` edited (those edits can change postgres's inputs). It is a
host-shell check, not a command inside the slim runtime. It prints no
configuration values or secrets and exits 0 (OK), 1 (mismatch) or 2 (error):

The check is recorded as [`scripts/ops/deploy/precheck.sh`](../scripts/ops/deploy/precheck.sh) (#201); run
`bash scripts/ops/deploy/precheck.sh` in the served checkout. `deploy.sh` runs it at each of these points.

- **`PRECHECK OK`:** continue. Every live Compose command still uses `--no-deps`; that, not this
  check, is what keeps postgres untouched.
- **`PRECHECK MISMATCH`:** Compose would recreate postgres if a command reached it. Stop the
  deploy or maintenance step. A backup with the recorded operations image and
  `--no-deps --pull never` stays safe and is required before any realignment. Identify the
  changed input without printing secrets; realign only with owner approval in a planned window
  (pg-restart-drift,
  recommendation 2). If the mismatch appears only on the second run, revert the `.env` or
  checkout change that caused it or treat it the same way.
- **`PRECHECK ERROR`:** wrong directory, postgres not running or not exactly one container, or a
  failed lookup. Stop and investigate; do not start postgres through Compose to "fix" it.
- The image comparison (local tag ID against the container's image ID) is stricter than
  Compose's own platform-digest check: it can report a mismatch Compose would ignore (index
  changed, platform content unchanged), never the reverse. Treat it as a mismatch anyway.
- **Deployment records** store the printed value as
  `"postgresStartedAt": {"before": "<StartedAt>", "after": "<StartedAt>"}` (rerun the check after
  the post-deploy probes). Compare `before` with the previous record's `after`. A change no deploy
  explains is an unexpected restart: check `/var/log/apt/history.log` for a Docker engine upgrade
  first, then investigate.

**Host upgrades.** Each `apt upgrade` that updates `docker-ce` or `containerd.io` restarts the
Docker engine, and with it postgres, pilot and every other running container, for a few
seconds (`live-restore` stays off by owner decision). Uncommitted transactions abort and the
request in flight fails. A write may also have committed just before its response was lost, so
reload and check the result before repeating it. The owner applies these upgrades at a quiet
moment, outside pilot sessions and backup captures (no package pinning), and then checks that
`/api/health` returns 200. Ubuntu's unattended upgrades do not include the Docker repository.

## Runtime file list (F-14)

`pnpm build` checks that the standalone project-file paths match the
[allowlist](../scripts/dev/standalone-trace-policy.json) derived from the shipped
`65932282` build. The check covers additions and removals outside the standalone
`.next/` and `node_modules/` directories. The offline release bundle selects its
reduced context explicitly and checks the subset for that context.
A new migration (or any other new shipped project file) fails `pnpm build` until its
path is added to the allowlist in the same task. F-14 records the addition during deploy.

The deploy compares the live and candidate `/app` trees before changing the runtime. The deployment evidence file
`f14-check.json` records file counts, additions and removals outside `app/.next/`, symlink changes, hardlinks,
advisories, and any blocking findings. Keep it with the deployment record. The file-count threshold and optional
expectation list provide context for the comparison. A missing, unreadable or malformed configured list produces a
warning. Unlisted files, count drift, and mismatched expectations also produce warnings.

| Optional list entry | Compared against |
|---|---|
| `app/<path>` or `app/<path> <sha256>` | File type and optional SHA-256. A Git-tracked file is also compared with its regular-file contents in the candidate revision. |
| `app/<path> -> <linkname>` | Exact symlink text at an untracked path. |
| `removed: app/<path>` | One live file or link that is absent from the candidate. |

F-14 blocks private candidate paths such as `app/config/public-snapshot`, `app/reports/private`, `app/.git`,
`app/.env*` configuration files and private import inputs. This covers empty directories and link targets as well as
files. The candidate also needs regular `LICENSE` and `LICENSING.md` files and must exclude sharp/libvips. F-14 needs
a successful image export to verify these conditions. The deploy script skips the check in `--dry-run`.

### Runtime file list: public-snapshot inputs (F-14, #197)

`config/public-snapshot/` holds inputs for the public-snapshot builder only
([PUBLIC_SNAPSHOT.md](operations/PUBLIC_SNAPSHOT.md)). Next excludes it and
`src/verification/` from the runtime trace. The release bundle's build
context omits `config/` entirely, and `src/verification/release-build-inputs.test.ts` checks that.
The `quality` and development stages keep the directory for the builder tests.

- **F-14 expectation:** `app/config/public-snapshot/` is **absent** from the runtime candidate. The
  owner's 2026-11-15 exact-path expectation for `app/config/public-snapshot/source-values.json` was
  dropped at the first deploy containing #197 (`8234d100`, 2026-11-15) and no longer applies.
- **That first deploy (`8234d100`):** F-14 showed exactly these removals outside `.next`, and no
  additions: `app/config/public-snapshot/allowlist.json`, `app/config/public-snapshot/private-identifiers.json`
  and `app/config/public-snapshot/source-values.json` (1841 → 1838 files).
- The live `operations` and migration images still copy the whole source tree, including this
  directory. F-14 checks only the runtime image.

## Post-deploy Host probes (D-117)

Run this asserting probe set on the Dell host after every live deploy (after `up` and the health
check, before rerunning the D-116 check for `postgresStartedAt.after`) and after any rollback. It is read-only.
The `curl` commands below use the host's curl, not a binary inside `pilot`.
Each part fails loudly on a status or content mismatch and on a transport error; the first
failure prints `PROBE FAIL …` and exits 1. Source:
caddy-host-check,
"1. Recommended"; it ran live on 2026-11-01 and passed. One check was added on adoption
(review finding): a 200 in part (b) must have an empty body (`size=0`), as the record observed.

The probe set is recorded as [`scripts/ops/deploy/probes.sh`](../scripts/ops/deploy/probes.sh) (#201); it reads the
site host and runtime URL from the private site file (`SITE_HOST`, `SITE_APP_URL`). `deploy.sh` and `rollback.sh` run it.

- **`PROBE OK`:** record it in the deployment record as `postDeploy.hostProbes: "PROBE OK (D-117 a/b/c)"`
  with the time, next to the allowed-Host health and About checks, which stay as before.
- **`PROBE FAIL`:** roll back immediately to the recorded rollback image (subject to the migration
  boundary below), rerun the probes and
  the health check on the rolled-back runtime, then stop and report (owner rule: a failed
  post-deploy probe means roll back first). If the probes also fail on the rollback image, the
  cause is outside the deploy (Caddy or the host): keep the rollback and report.
- **Migration boundary:** an image-only rollback is valid only if the deploy applied no migration
  that image-only rollback cannot cross (so far `0012`, `0013`, `0014` and `0016`; see
  [RECOVERY_RUNBOOK.md](operations/RECOVERY_RUNBOOK.md) and the deployment record). The served runtime does not
  check the schema at startup and `/api/health` only runs `SELECT 1`, so an incompatible image can
  start and look healthy. After such a migration never start an image from before it: leave the new
  runtime as it is, stop and report. Restoring the pre-deploy
  backup is destructive and needs owner approval. Once a milestone is saved or
  a phase is removed, use a rollback runtime that supports migration 0035.
  An older runtime can silently clear a saved milestone if it revises that
  phase, even before the first phase retirement.
- In Entra mode, probe `/api/projects` and `/api/about` through Caddy with no
  session and require 401 `SIGN_IN_REQUIRED`. The runbook covers signed-in checks.
- `probes.sh` exits 1 on `PROBE FAIL`; `deploy.sh` treats that as a failure and rolls back.
- **Never expect 403 for a foreign name through Caddy.** Caddy routes only `<site-host>`
  to the app and answers other hosts itself (ADR-035 note of 2026-11-01); the app's 403 for a
  foreign name is observable only on `127.0.0.1:3000` (part a).
- Part (c) depends on Caddy's host matcher ignoring the port. Rerun the set after any Caddy
  upgrade or Caddyfile change; a failure there is a finding about Caddy, not a reason to drop
  the part.
- The probes run on the host itself (sources `127.0.0.1`), not from a separate LAN client.

## Release-image retention (D-118)

Run on the Dell host after every live deploy, once the post-deploy probes passed (and after any
rollback), without asking, while holding the ship lock `<operator-home>/tmp/scopesigma-ship.lock` (a
deploy already holds it; a standalone run takes it with `flock -w 7200`), so no other deploy tags or
builds images meanwhile. Standard release retention keeps the live image and selects **one** rollback image
per family (D-153, amended 2026-11-11). `KEEP_REVS` names exactly **one** rollback revision: the release
that was live before this deploy, whose `dell-rollback-<rev>` pilot/operations pair and
`main-migrate:dell-rollback-<rev>` tag the deploy just tagged. After a
rollback, which tags no new pair, it names the newest `dell-rollback-<rev>` pair that still exists.
`KEEP_PG` names the one PostgreSQL rollback tag. Use the `postgres:…-rollback-<date>` tag recorded by the
latest deployment that **changed** the postgres image and verify it resolves to the recorded rollback image ID.
For #474, the prior PostgreSQL 18 image had Docker image ID `sha256:f1031bf6…`.
The `0fafdfb6` record passed `postgres:18.6-alpine3.23-rollback-20261113` as `KEEP_PG`. That tag resolved to
`sha256:a0cbdbbc…` at rollout preparation. The `-rollback-20261120` alias and the `pg18-0fafdfb` aliases
created by the one-off cutover were removed with the PG18 purge on 2026-11-20; do not pass them. The next
standard deploy passes `postgres:19.0-alpine3.23-rollback-20261120` as `KEEP_PG` (created 2026-11-20 on the running PG19
image `sha256:8b9e23fd…`; verify it resolves to that ID). Standard `run.sh` runs retention
automatically after a passed deploy and completion probes. Tags that alias the running PostgreSQL image or the
`KEEP_PG` image stay and hold no extra space. An older
release is restored by rebuilding it from Git with the recorded build procedure; a rollback across a
migration that image-only rollback cannot cross also needs a backup restore and explicit owner
approval, and the deploy that applies such a migration says so in its deployment record.
The procedure is recorded as [`scripts/ops/deploy/retention.sh`](../scripts/ops/deploy/retention.sh) (#201; the former
docs block, with `KEEP_REVS`, `KEEP_PG`, `DRY_RUN` and `PRUNE_CACHE` as arguments and the compose override and output
directory from the site file). Run `retention.sh --keep-rev <previous-rev> --keep-pg <postgres-rollback-tag> --dry-run`
first and check the listing; then run it again with `--remove` instead of `--dry-run` within 60 minutes (`--no-prune-cache`
while another task may be building, `--lock-held` when the caller passes the ship lock on file descriptor 9. `run.sh` does both runs).
The removal run aborts unless it computes exactly the listing the preceding dry run saved.



The script runs as its own `bash` process, so `set -e` also holds when an agent's
tool wraps the command, and every Docker query, `grep` membership check and file write is checked
explicitly as well; an abort or the dry-run exit ends only that process, not the operator's shell.
It aborts **before removing
anything** if:

- `KEEP_REVS` does not hold exactly one well-formed revision or `KEEP_PG` is not a
  `postgres:…-rollback-<8 digits>` tag (a placeholder left counts as malformed), `PRUNE_CACHE` is not
  `0` or `1`, or a kept image is missing: the pilot/operations pair, `main-migrate:dell-rollback-<KEEP_REVS>`,
  `scopesigma-site-main-migrate:latest` or `KEEP_PG`;
- the compose file cannot be read, or a Docker query, image inspection or `grep` fails;
- a container disappears while its image is being read (run again);
- no dry run was saved in the last 60 minutes, or the removal run's listing differs from it.

A dry run first deletes any older saved listing. Once removal has started, a failed recheck or container
list stops further untagged-image removals. A refused `docker rmi` only prints a `NOTE` and the block
continues, because a refusal removes nothing and every later item has its own guards; record the
refused tags or IDs.
It never removes a ScopeΣ or `postgres` tag referenced by `<site-compose-override>` or a tag that
`docker ps` prints for a running container (the protection compares tag text; a container started
from another tag of the same image is covered by `docker rmi`). The pilot/operations pattern
cannot match the `:dell` tags, postgres or non-ScopeΣ images. The server override keeps the
development `app` service only in profile `dev`, with no image tag of its own (its obsolete development
image was removed on 2026-11-11, #35; a `--profile dev` start would build an untracked image); never run it on live, and do not
delete the service from the override: `compose.yaml` defines it without a profile, so a default `up` would
then start it. Its one-shot helper `workspace-permissions`, which mounts the dev cache volumes, is also in profile
`dev` (moved from `tools` on 2026-11-13, #105), so `--profile tools up` and `--profile tools run operations|quality`
no longer start it; naming `workspace-permissions` explicitly would still run it and recreate those volumes, so never do that on live.

**PostgreSQL images.** Only tags of the official `postgres` repository ending in `-rollback-<8 digits>` are
candidates. Release tags such as `postgres:19.0-alpine3.23` and `postgres:19.0-bookworm` fall outside
that pattern. A candidate is removed only when its image ID is neither the `KEEP_PG`
image nor an image any container, running or stopped, uses, so the tags that alias the running postgres
image stay. The block removes tags only; it never stops or recreates postgres.

**Migrate images.** `scopesigma-site-main-migrate` (the image `docker compose run migrate` uses)
has its own rules: `:latest` and `dell-rollback-<KEEP_REVS>` are kept (image-only rollback retags
it as `:latest`); every other `candidate-*`, `dell-rollback-*` and `dell-schema-*` tag whose image no
container uses is removed (D-153 amendment of 2026-11-11; before, every `dell-rollback-*` tag stayed), plus untagged images labelled as this project's `migrate` service whose image ID no
container, running or stopped, uses; each such image is rechecked immediately before `docker rmi`.
Untagged images are found from an empty `RepoTags`, never with `--filter dangling=true`: on this
host's containerd image store that filter also lists tagged images (on 2026-11-04 it reported
`postgres:18.6-alpine3.23-rollback-20261104` as `<none>`), and `docker rmi <id>` would delete such an
image. Migrate images built with plain `docker build` carry no Compose labels, so an untagged one is
listed by neither query and stays. A deploy that rebuilds the migrate image **must** first tag the
previous `:latest` as `dell-rollback-<previous rev>` (as the `b388292` deploy did); otherwise a
Compose-built previous image becomes untagged and this block removes it.

Removing a tag deletes the image only when it was its last tag; `docker rmi` refuses to delete an
image a container uses. `docker builder prune -f` clears unused build cache of every project on the
host (owner global rule); set `PRUNE_CACHE=0` while another task may be building and let the last
one prune. Do not use a host-wide `docker image prune`.
Recheck `/api/health` afterwards, record the dry-run listing, the removed tags and image IDs and both
`docker system df` outputs in the deployment record, and update the handoff "Rollback" list to the
kept tags (the pilot/operations pair, the `main-migrate` rollback tag and the `KEEP_PG` postgres tag).

## Nightly full gate (D-148)

[ADR-082](adr/ADR-082-tiered-verification-gate.md). `scripts/nightly-gate.sh` runs the full gate
on `origin/main` once a night, unattended and without agent usage, on the Dell host as `<operator-user>`:
`gate.sh` posts `scopesigma/gate` on that head; a posting failure warns without changing the gate result.

- It takes `<operator-home>/tmp/scopesigma-nightly/nightly.lock` (`flock -n`; a second start exits
  0) and allocates a fresh `runs/<utc-time>-<random>/` directory. It fetches `origin/main`
  and skips when that head equals `last-full-audit-pass` in the nightly state directory.
- It creates a detached worktree `<operator-home>/tmp/scopesigma-nightly/scopesigma-nightly` of that
  head, outside the served checkout, runs `scripts/isolated-dev-env.sh init` there (Compose project
  `scopesigma-dev-scopesigma-nightly`, port 3400–3499, never the live project, port 3000 or live
  images) and `scripts/gate.sh --base <head> --full` under the host gate lock
  `<operator-home>/tmp/scopesigma-gate.lock` (waits up to two hours for an agent's gate).
  `--full` always includes the configured F-19 performance lane. The
  [gate resource budget](operations/ISOLATED_DEVELOPMENT_ENVIRONMENT.md#gate-resource-budget)
  selects its mode and determines when it can run alongside the browser lane.
  A failure names `f19-budgets (performance lane)` in the
  `gate-red` title/body (or the update to an existing issue).
  Nightly copies the gate's evidence to a new `evidence/` subdirectory in the run directory.
  It resolves relative evidence paths from the nightly worktree and accepts absolute
  paths that resolve inside that worktree. An out-of-tree path or occupied archive
  is refused and recorded in `gate.log`.
  It holds that lock through a second phase, `scripts/nightly-axe-audit.sh`: full
  `A2_AUDIT=nightly` at 1920×1080, 1440×900 and 1280×720, light and dark, one browser
  worker and no retries. The audit runs even if the full gate fails. It builds in the
  isolated quality container and copies JSON, screenshots and failure artifacts to
  the run's `axe/` subdirectory outside Git before removing the container. `audit.log` records
  wall time, and `axe/playwright.json` preserves case titles, owning specs and projects.
  Failures use the same `gate-red` path as other phases.
  #126 measured 552 screen scans (92 per width/theme) in 19.0 minutes with one
  worker on a second server; allow about 20 additional minutes including the audit's
  fresh build. Host load and fixture growth can change that budget.
- Before releasing the host gate lock, the `relabel` phase attempts up to five identified failed
  cases once each with one worker in the isolated project. Reruns and selection replay share
  a five-minute budget, including time reserved to stop a timed-out container. Cases skipped
  when either limit is reached are labelled `not relabeled: cap reached`.
  A case that passes is labelled `flaky under load`.
  A confirmed failure is labelled `fails alone`. Missing or ambiguous rerun evidence is marked
  `rerun unavailable`. Vitest suite failures are labelled in the report and skip isolated reruns.
  The original gate and audit results determine the verdict.
- Afterwards, pass or fail, it runs `isolated-dev-env.sh destroy --keep-build-cache` and only then
  removes the worktree; a worktree without an initialized environment (no marked `.env`, e.g.
  after a failed init) has nothing to destroy and is removed directly. If destroy fails, the worktree and its `.env` stay for inspection,
  `cleanup-pending` is written and the next start retries the cleanup before anything else
  (also before the unchanged-head skip). Each phase writes its log in the run directory.
- The `report` phase writes `nightly-report.json` and `nightly-report.md` beside the phase logs in
  `runs/<utc-time>-<random>/`. They include the result, elapsed time and test count per lane,
  recorded timing advisories where comparable evidence is available, and failures with their
  tier and rerun label. The reporter can use Playwright list output when the JSON results
  are unavailable. Both reports name the unavailable result files for each affected lane
  and flag a missing `verification-run.json` when the gate ran. If the evidence gives a count
  but omits failure details, the report shows the count alongside the missing filenames.
  A tally from a run without a final count is reported as a lower bound.
  The report uses first-parent commits since `last-full-audit-pass` and
  replays their changed paths against the nightly revision's change-gate rules. Selection can
  be unavailable, for example when a commit computed a full gate or the previous green revision
  is absent. A failure without an identified case stays visible through its phase and command.
  The `gate-red` issue includes the lane summary, up to ten failures with tiers and labels,
  and up to twelve suspect commits. It names omitted counts and gives the full report path.
  Issue bodies and comments are capped at 48,000 bytes, including the phase log excerpts.
  The **Needs a ticket** section lists cases labelled
  `flaky under load` on three or more distinct UTC nights in the seven-day window ending on the
  current run date. Operators can file follow-up tickets from that list.
- After cleanup, including an unchanged-head skip or a red gate, it runs
  `scripts/dev/task-cleanup.sh --sweep --remote --dry-run`, then `--sweep --remote`
  from the checkout root. Both outputs go to the run's `task-cleanup.log`.
  Sweep failures warn on stderr without changing the gate result or its `gate-red` issue.
  Nightly `--dry-run` only prints these two commands.
- It records the head in `last-full-audit-pass` only when the gate, full audit and cleanup passed (older
  `last-full-pass` records do not skip the first audited run). Phase failures
  of fetch, worktree, init, lock, verification, audit and cleanup (including a retried earlier cleanup) comment on the
  open GitHub issue labelled `gate-red`, or open one, naming the failed phase(s), the failing gate command
  or the wrapper cause, and up to the last 40 log lines of each failed phase. If no verification command
  failed, the report uses the error in a failed `gate-run.json`. An output write failure can involve
  `gate.log` or stdout. If neither source records a cause, the report says so. Log tails contain
  synthetic gate data only, with colour codes stripped and URL credentials and
  `*PASSWORD*`/`*TOKEN*`-style values masked. If the issue lookup
  itself fails, no issue is created; the report stays in the run folder, the script exits
  non-zero and the next run reports. Failures of the script's own bookkeeping are not reported
  as an issue; check `cron.log`. While a `gate-red` issue
  is open, nothing is deployed except its fix or a rollback. A red head is re-run each night until
  it passes or `main` moves.
- A gate runner resource error triggers one further full gate with one worker per kind.
  A persistent error opens or updates `gate-runner-error`. The scheduler creates the
  label if needed. An independently failed audit still reports under `gate-red`.
  See [Gate host profile](operations/GATE_HOST_PROFILE.md).
- `scripts/nightly-gate.sh --dry-run` prints every mutating step instead of running it.
  `src/verification/nightly-gate.test.ts` runs the real script against stand-in `git`, `gh` and
  worktree scripts, including a failure in every phase.

**Install at ship (orchestrator).** Create the label once:
`gh label create gate-red --color B60205 --description "Nightly full gate failed on main (D-148)"`.
Then `mkdir -p <operator-home>/tmp/scopesigma-nightly` and add this line with `crontab -e` as `<operator-user>`
(host clock is UTC; 01:30 UTC is outside the usual working hours):

```cron
30 1 * * * HOME=<operator-home> PATH=<operator-home>/.local/bin:/usr/local/bin:/usr/bin:/bin <served-checkout>/scripts/nightly-gate.sh >> <operator-home>/tmp/scopesigma-nightly/cron.log 2>&1
```

It runs the script from the served `main` checkout, so the reviewed version runs; the script only
fetches there and adds or removes its own worktree. `gh` (in `~/.local/bin`) needs the existing
login of `<operator-user>`. Check after the first night: `tail <operator-home>/tmp/scopesigma-nightly/cron.log`.

**Disable:** delete the line with `crontab -e` (or prefix it with `#`). A running night finishes
and cleans up after itself; to stop it at once, run `pkill -f scripts/nightly-gate.sh`, then in
`<operator-home>/tmp/scopesigma-nightly/scopesigma-nightly` run `scripts/isolated-dev-env.sh destroy
--keep-build-cache` and `git -C <served-checkout> worktree remove --force
<operator-home>/tmp/scopesigma-nightly/scopesigma-nightly`, then delete `cleanup-pending`. Otherwise the
next start retries the cleanup itself.

## Backup

**Interim pilot storage accepted 2026-11-05:** D-132 /
[ADR-072](adr/ADR-072-connected-usb-interim-pilot-backups.md) permits the tested USB
attached to the Dell, unencrypted and writable by all local users, under owner custody.
Stronger storage protection is deferred until the application is feature complete.
This exception qualifies general protected/independent-storage guidance below; it does
not claim offline or host-loss protection. Policy A verification, cadence and retention
remain. Owner-only coverage includes pausing pilot edits when checkpoints cannot be
maintained. The owner accepts pausing work until Dell repair/replacement if it is
unavailable; no standby required and the eight-working-hour objective is unproven.
Pilot authorization remains separate.

### USB mount (D-132)

The owner added a persistent mount on 2026-11-12, after a host reboot on 2026-11-11 left the stick unmounted and two
deploys without their USB copy. `/etc/fstab` on the Dell:

```text
UUID=<backup-filesystem-uuid>  <backup-mount>  exfat  uid=<operator-uid>,gid=<operator-gid>,umask=000,nofail,x-systemd.device-timeout=10s  0  0
```

- `UUID=<backup-filesystem-uuid>` is the approved backup volume's filesystem ID, so the mount survives a changed device name.
- the installation-specific `uid`/`gid` (`<operator-user>`) and `umask=000` keep the D-132 "writable by all local users" exception.
- `nofail` and the 10 s device timeout let the host boot without the stick.

Operator guidance (no script automates it): before the USB copy, the deploy executor runs
`findmnt <backup-mount>`. If the stick is missing, it records the copy as SKIPPED with the prepared archive path
and reports it as an owner item; `restore-drill.sh copy` also refuses a copy onto the Dell's own disk. Agents cannot
mount it (no sudo for `<operator-user>`). The mount at boot is unproven until the first reboot after 2026-11-12.
ADR-072 accepts only this tested stick: a replacement needs owner acceptance and a verified copy first, then a new fstab
line with its UUID (`lsblk -o NAME,UUID,LABEL`).

### Authoritative recovery artifact

PostgreSQL backup is the V0 recovery mechanism. Migration `0038` adds the
installation company logo and its immutable, attributed revision history
([ADR-119](adr/ADR-119-customer-report-company-logo.md)). A full database backup
and restore carry that history, including the current logo or its removal.
Project transfer carries only project data.

Every backup capture, including CLI `pnpm db:backup` before deployment, browser
downloads, pre-purge captures and any fresh capture prepared for a D-081 drill copy,
requires available backup-directory space of at least the greater of 2 GiB or three
times the newest retained `.dump` size. Below that reserve, capture stops with
“Insufficient free space to prepare a fresh backup. Free backup storage and try again.”
The CLI exits unsuccessfully, browser downloads return HTTP 507 `BACKUP_STORAGE_FULL`, and purge
returns HTTP 507 `PURGE_BACKUP_STORAGE_FULL` and deletes nothing; any other pre-purge backup failure also deletes nothing. Operators must free or expand storage deliberately;
backups are never automatically pruned. Browser downloads use twice that reserve plus archive headroom; ordinary captures keep the reserve above. Once a download's backup is verified and kept, a later packaging failure (archive headroom, hard links, tar) returns HTTP 503 `BACKUP_PACKAGING_FAILED`; the backup stays on the server and the server log records the failure class (storage full, or the error type and code).
Limitation: a browser download archive is published by hard-linking its synced
`.tar.gz.partial` to the final name (`link()`, never replacing a file), so the backup
directory needs a filesystem with hard-link support (ext4 is fine); on vfat/exFAT or a
network filesystem without hard links, downloads fail with HTTP 503.

Restore only backups from the server's own backup directory, or backups verified
against the SHA-256 recorded in the deployment record or purge log. A dump runs as
the admin role in the new database.

Use the prepared, recorded operations images with the configured project/overrides:

```text
docker compose run --rm --no-deps --pull never operations pnpm db:backup
docker compose run --rm --no-deps --pull never recovery-operations pnpm db:restore -- /backups/<backup>.dump --database scopesigma_restore_<unique_name>
```

Start `recovery-postgres` first as in RECOVERY_RUNBOOK
(`docker compose --profile recovery up -d --no-deps --pull never --wait recovery-postgres`).
Plain local restore drills need a private `PURGE_DB_PASSWORD`; restore refuses the
published one. For local preparation only, build task images separately in the isolated worktree
before use. Never add `--build` on the live host; it can re-tag a recorded image.

Backup metadata includes:

- UTC timestamp;
- application/schema version;
- PostgreSQL version;
- database name;
- checksum.

The dump and verification manifest share one exported read-only snapshot. Restore
refuses an existing target and verifies all stored rows (including baseline history),
schema, sequence state and migrations before issuing a success receipt. Derived
snapshot/comparison/report hashes are capture-time diagnostics, not stored data; they
are not re-rendered with different recovery code. See the stored-data verification
rule in [RECOVERY_RUNBOOK.md](operations/RECOVERY_RUNBOOK.md). The separate recovery instance has its own
volume and no host port. Recovery preserves an existing application login's password
and verifies its restricted grants. Keep confidential dumps and matching metadata
together under protected storage; `reports/private/backups/` is the local ignored
location, not an off-device backup policy. Follow the recovery runbook for prerequisites
and failure handling, and the [pilot runbook](operations/PILOT_RUNBOOK.md) for runtime and secrets.

### Baseline Report

A human-readable report may include:

- project/baseline metadata;
- scope hierarchy and totals;
- estimate/component summaries;
- phase allocations;
- A/B delta and drivers;
- recorded local actor name (visible assurance labels are omitted under D-097);
- source references.

Customer reports display whole hours. A System admin can upload, replace or
remove the installation logo from **Admin › Company logo**. In local mode, the
panel requires a super-admin session and a named browser profile for writes.
PNG and JPEG up to 1 MB are accepted after a content check and raster decoding.
The report header includes the configured logo on screen and in print/PDF.

This report is not a backup and is not re-importable in V0.

### Source files

Original Excel workbooks, phase exports, screenshots, and issued reports are stored outside the Git repository. SharePoint may be used later as controlled document storage.

## Database migration policy

- commit generated SQL migrations;
- never rely on destructive schema push in a shared database;
- back up before destructive migrations;
- test migrations against a clean database and representative data;
- prefer additive changes once real pilot data exists.

## Security model and self-hosting

ScopeΣ V0 is built for one team on a network that team trusts. Read this section before you
install it, change how it is reachable, or enable an optional feature. It records the
self-hosting guidance from the pre-publication security review of 2026-11-13 (#117).

### No login, by design

V0 has no user accounts and no permission system (D-097 /
[ADR-044](adr/ADR-044-required-named-local-identity.md)). The browser-local profile name records
who made a change; it proves nothing and grants nothing. Anyone who can open the address can read
every project, make attributed changes under any name and download a full database backup.
The bug-report button opens GitHub using the reporter’s own account. Only super admin is gated, by a shared password
([Super admin can be locked out from the network](#super-admin-can-be-locked-out-from-the-network));
that password is not user authentication.

- Run ScopeΣ only on a network where everyone who can reach it may do all of that.
- Never publish it on the open internet. For remote access, use a VPN or a private overlay
  network that admits only trusted people and devices.
- Accounts and roles come after V0 ([Future authorization](#future-authorization)).

### Hidden is not private

Hiding a project removes it from the project list. It does not restrict access: a hidden project
stays readable by anyone who has its link, and the internal baseline report (with internal
reasons) is not access-controlled either. Backups contain every project, hidden ones included.
Do not rely on hiding a project, or on the choice between the customer and the internal report,
to keep information from people who can reach the instance.

### Plain HTTP unless you add TLS

The installer serves plain HTTP. Project data, the super-admin password and the super-admin
session therefore cross the network unencrypted, and anyone able to observe that traffic can read
them. On any network you do not fully control (shared offices, Wi-Fi, guest segments), put a TLS
reverse proxy in front of ScopeΣ. Use super admin only over HTTPS or from the server itself.

The installer's plain-HTTP setup is meant only for a network you fully trust. The maintainers' own
deployment always uses the stricter setup: loopback binding, and trusted-network access only
through Caddy over HTTPS (D-079; see [Security boundary](#security-boundary)). That is the
recommended setup for any instance that holds real project data.

**Example: Caddy in front of an installer instance.**

1. Install with the plain-HTTP port bound to loopback, and with the DNS name users will type:

   ```text
   ./install.sh --hostname scopesigma.example.internal --bind-address 127.0.0.1 --port 8080
   ```

2. Add a site block to the Caddyfile and reload Caddy:

   ```text
   scopesigma.example.internal {
       tls internal
       reverse_proxy 127.0.0.1:8080
   }
   ```

   `tls internal` issues the certificate from Caddy's own local authority, so client devices must
   trust Caddy's root certificate. Alternatively, replace that line with your organisation's
   certificate (`tls <cert.pem> <key.pem>`), or use a publicly trusted certificate obtained by
   ACME DNS validation.

3. Keep Caddy's default forwarding of the original `Host` header and the forwarding headers. The
   application accepts only the hostname given to the installer, and it compares each write's
   browser origin with that host.
   For separate client limits behind Caddy, add `SCOPESIGMA_TRUSTED_PROXIES=<exact-proxy-socket-IP>`
   to the installed `.env` and recreate app. Use the proxy address seen inside the container
   (usually the Docker bridge gateway:
   `docker inspect "$(docker compose ps -q app)" --format '{{range .NetworkSettings.Networks}}{{.Gateway}} {{end}}'`),
   not a client subnet; invalid configuration trusts nobody. Keep `SCOPESIGMA_BIND_ADDRESS=127.0.0.1`
   so only the proxy reaches the published port. Without a reverse proxy, leave
   `SCOPESIGMA_TRUSTED_PROXIES` empty (the default): each browser's own address is used and
   forwarding headers are ignored. Without it behind Caddy, all clients share Caddy's address,
   so three failed super-admin logins from any device lock super admin for everyone for 15 minutes.
   Check the gateway again after the Compose network is recreated (`docker compose down`).
4. Allow port 443 only from the trusted network, and do not log `Authorization` headers.
5. Check the result: open `https://scopesigma.example.internal`, choose a profile, switch to Edit
   and save a change. A 403 response means the hostname or the forwarding headers did not reach the
   application unchanged.

Large editing requests (retirements over 256 KiB) require `Content-Length`; a proxy forwarding them chunked without it receives HTTP 411. Buffer request bodies and preserve or set `Content-Length` (Caddy/nginx defaults preserve normal browser requests).

This example has not been verified as a fresh installation. Adapt it to your proxy and
certificate setup.

### Super admin can be locked out from the network

Three failed super-admin attempts from one client block that client for the rolling
15-minute window. Five failures across the server block everyone, the operator included.
Multiple clients can still exhaust that global backstop. Normal use is unaffected, and existing super-admin sessions stay valid.

- To clear a lockout, recreate or restart the application container. This also ends every
  super-admin session.
- If lockouts recur, find the device on your network that causes them.
- Keep super admin disabled (empty `SCOPESIGMA_ADMIN_PASSWORD_HASH`) while you do not need it.

Details are in [Super admin password](#super-admin-password-install-time-adr-053).

<a id="bug-reporting-acts-with-the-operators-token"></a>

### Bug reporting uses the reporter's GitHub account

The [bug-report link](#bug-report-link-d-170) opens GitHub in the browser. Users need their own
GitHub account; the server neither files issues nor uses the operator's token.

### Self-hoster resource hardening (#118)

Client limits use the socket IP, with IPv4-mapped IPv6 normalized. Behind Caddy, set
`SCOPESIGMA_TRUSTED_PROXIES` in the installed `.env` to the exact proxy socket IP(s)
seen inside the application container, comma-separated, then recreate app. This may
be the Docker bridge gateway rather than 127.0.0.1; verify it for your network.
Trusting that gateway is safe only with `SCOPESIGMA_BIND_ADDRESS=127.0.0.1`,
so remote clients cannot reach the published port directly and forge forwarding headers.
Never list client networks or use CIDRs. Invalid entries cause a startup warning and
all forwarding headers are ignored. Only an explicitly trusted socket may supply
X-Forwarded-For; the right-most non-trusted address is used. Without the preload,
requests share an unknown bucket. IPv6 clients share their /64 prefix, while proxy
trust matches the canonical full address. Blank/missing X-Forwarded-For falls back
to the trusted socket; malformed entries use unknown. Client IP is a resource-limit key, not identity.

**Default without a reverse proxy:** leave `SCOPESIGMA_TRUSTED_PROXIES` unset or empty. Nothing is
trusted, every request is keyed by its socket address and X-Forwarded-For is ignored. Setting it
without a proxy in front would let any client that can reach the port choose its own limiter key.

#### Live Dell runtime (#182)

The live `pilot` service (`compose.pilot.yaml`) passes `SCOPESIGMA_TRUSTED_PROXIES` from the
served checkout's untracked `.env` (empty default). Caddy runs on the host and reaches the
container through the loopback-only published port, so the app sees it as the gateway of the
live Compose project's network. Set exactly that one address, found on the host with
`docker inspect "$(docker compose --profile pilot ps -q pilot)" --format '{{range .NetworkSettings.Networks}}{{.Gateway}} {{end}}'`,
then recreate `pilot`. Only the host-side hop is trusted: the published port binds to
`127.0.0.1`, so LAN devices reach the app only through Caddy, and Caddy (without a
`trusted_proxies` setting of its own) replaces any client-supplied X-Forwarded-For with the
client's address. Processes on the Dell host itself also connect through the gateway and are
trusted like Caddy. Other containers on the project network connect with their own address and
are not trusted.

If the network is recreated with another subnet, the stored address no longer matches and the
app falls back to the shared gateway key (the pre-#182 behaviour, not spoofable). Check the
gateway again after any `docker compose down` or network change.

Distinct-client probe through Caddy (no project writes; four failed super-admin logins, one below
the five-failure server backstop). It needs super admin enabled and **fresh limiter counters**: run it
immediately after `pilot` was recreated (a restart clears all limits) and before anyone uses super
admin; to repeat it, recreate `pilot` again or wait a quiet 15 minutes. Use two real sources that
the live Caddy site admits. Its access rule allows only the trusted LAN range and loopback
(`127.0.0.1`), so:

- **X** is a second LAN client inside the trusted LAN range, not the Dell host and not a device
  on another subnet (those time out or get `403`). It connects to Caddy on the Dell's LAN address.
- **Y** is the Dell host itself connecting to Caddy on `127.0.0.1`, so Caddy sees `127.0.0.1` as
  its client. Do not use the Dell's own LAN address for Y: Caddy answers `403` ("limited to the
  Trusted network") before the request reaches the app.

```bash
# Same function on both sources; S = site host, A = the address Caddy is reached on:
# the Dell host's LAN IP on X, 127.0.0.1 on Y.
try() { curl -sSk -o /dev/null -w '%{http_code} ' --resolve "$S:443:$A" -X POST \
  -H 'Content-Type: application/json' ${1:+-H "X-Forwarded-For: $1"} \
  --data '{"password":"probe-182-not-the-password"}' "https://$S/api/admin/session"; }
# On X (A = the Dell host's LAN IP): three attempts, each claiming a different forwarded address.
try 192.0.2.10; try 192.0.2.11; try 192.0.2.12; echo
# Then on Y (the Dell host, A=127.0.0.1): one attempt.
try; echo
```

| X | Y | Meaning |
| --- | --- | --- |
| `401 401 429` | `401` | **Pass:** Caddy's client address is used, X's forged headers are ignored, X and Y have separate keys. |
| `401 401 429` | `429` | Shared key: the setting is missing or names the wrong address (pre-#182 behaviour). |
| `401 401 401` | any | Forged headers are honoured: stop and fix the proxy trust before go-live. |

`403` means super admin is disabled, the Host was rejected or Caddy rejected the source address; the probe is then not applicable.
Recreate `pilot` right after the probe: X stays locked and the server is one failure from the
backstop for 15 minutes. The diagnosis log does not
record client addresses, so these response codes are the evidence.

Super-admin: 3 failed logins/client/15 minutes plus 5/server/15 minutes.
Each limiter tracks at most 1,000 clients, evicting expired then least recently used entries;
restart clears limits and admin sessions. Shared NAT addresses share limits.
The global backstops still allow network-wide denial of service by multiple clients.

Backup downloads retain the verified dump and metadata. Only the temporary tar.gz
and its partial are deleted when streaming ends, fails or is cancelled; startup
removes stale files matching the generated archive pattern. Downloads are serialized
and limited to one successful preparation per 60 seconds (429, Retry-After). They
require twice the normal backup reserve: 2 × max(2 GiB, 3 × newest dump size),
plus conservative archive headroom (twice the dump/metadata bytes plus 1 MiB).
At admission and before every asynchronous, backpressured dump write, the candidate
is bounded so that, after the dump, 1 MiB metadata allowance and the archive headroom,
remaining free bytes ≥ 2 × max(2 GiB, 3 × max(previous dump, candidate bytes)). Admission uses the larger of the previous dump and
pg_database_size(current_database()) (fallback: previous dump) as the candidate estimate.
Equivalently, with R = max(2 GiB, 3 × previous dump), the dump budget is
min(floor((free − 2R − 4 MiB) / 3), floor((free − 4 MiB) / 9)) (D-169). Actual metadata
size is checked before accepting the pair; a packaging failure after that returns 503
`BACKUP_PACKAGING_FAILED` and keeps the backup.
An over-budget capture is aborted, its incomplete pair deleted, and 507 returned.
Concurrent filesystem writers can still consume shared free space.
On the first start after upgrade, stale current-prefix (`ScopeSigma-*.tar.gz`) archives matching the generated filename pattern are removed automatically.
Archives from earlier product names (before D-161) are not removed automatically.
They duplicate retained dump/metadata pairs; operators may delete them after checking
that the matching `.dump` and `.dump.json` both exist.

Real backups and purge keep their existing reserve. Retained dumps still need
operator storage monitoring and retention; downloads do not prune them.

Ordinary JSON writes accept at most 256 KiB. Editing bodies above 256 KiB require Content-Length (411 otherwise); chunked editing stays capped at 256 KiB. Declared editing accepts 20 MiB for retirement revision maps, independently of the
5,000-item per-import-file limit. Projects have no fixed item maximum: a single
retirement remains bounded by the transport ceiling (about 130,000 entries in each
of two UUID maps, less envelope overhead); exceptionally larger subtrees must be
retired in smaller operations. Import/refresh keep the 10 MiB file
transport limit; login and backup requests keep their smaller limits.
Application SQL statements time out at 15 seconds with a non-retryable 503; reduce
the operation size before trying again. Largest-volume import commits, baseline
creation and delta reports have not been timed under this limit; this remains an
unverified large-volume limitation. The limit is per
statement, not a transaction deadline. pg_dump runs separately.

Browser write routes share one request guard and one error envelope (#235): the guard checks
the Host allowlist where a route has one, same-origin, a JSON content type and the actor, and
one reader bounds and parses request bodies as strict UTF-8 JSON. A lost or recovering
database answers a retryable 503. An unexpected server error answers a non-retryable 500
(`INTERNAL_ERROR`, or `IMPORT_FAILED`/`REFRESH_FAILED`) and is recorded as an error-level
`http.request` event with the sanitized error in the diagnosis log; retrying the same request
would repeat it.

Release app runs read-only with a 256 MiB /tmp tmpfs, 512 PID limit, no Linux
capabilities and no privilege escalation. Migration/operations use the same read-only root, tmpfs and PID limit, drop all capabilities
and forbid privilege escalation. PostgreSQL drops all capabilities and adds back only
CHOWN, DAC_OVERRIDE, FOWNER, SETGID and SETUID for initialization; privilege escalation stays forbidden. Backup storage remains writable.

CSP uses a fresh request nonce and strict-dynamic for scripts, including Next flight
scripts and the appearance bootstrap. The same nonce-protected head script sets Zod
jitless mode before client schemas load, avoiding its eval capability probe. Pages
render dynamically so nonce values are
never cached in static HTML. Production permits neither inline scripts without a
nonce nor unsafe-eval. Inline styles remain allowed for the grid's runtime sizing;
images permit data/blob, fonts self/data, connections self. Development additionally
permits eval and WebSocket connections for Next tooling.

### Development database passwords

The source repository's `compose.yaml` and `.env.example` contain fixed database passwords ending
in `_local_only`, for local development and tests. They are public, so never use that setup for an
instance other people rely on.

- Install with the release bundle (`install.sh`). It generates three random database passwords and
  keeps them in a private `.env` (mode 600).
- If you deploy from a source checkout anyway, set your own random `POSTGRES_PASSWORD`,
  `APP_DB_PASSWORD` and `PURGE_DB_PASSWORD` before the first start. Only the published purge
  password is checked automatically: migration refuses it, and in production super admin stays
  disabled while it is in use. The owner and application defaults are not checked.

## Security boundary

V0 requirements:

- bind the application port to loopback; trusted-LAN access only through the reviewed
  Caddy route (D-079);
- exact request Host allowlist on every route (`SCOPESIGMA_ALLOWED_HOSTS`, ADR-035);
- every application HTTP response (pages, `/admin`, API routes, static assets,
  Host-rejection 403/503 and trailing/repeated-slash or absolute-form 308 redirects) refuses
  framing with `Content-Security-Policy: frame-ancestors 'none'` and `X-Frame-Options: DENY`.
  The values live in `src/config/anti-framing.ts`. `src/proxy.ts` sets them, and a Node
  preload compiled from `src/config/node-response-headers.ts` sets them before Next.js
  routing, because Next.js's internal slash redirects bypass both config headers and the
  proxy. The dev/start scripts and the runtime image CMD load the preload before Next.js
  starts, so the first request is covered too; it adds headers only and leaves status,
  `Location`, body and Host handling unchanged. It relies on the
  [Node HTTP diagnostics channel](https://nodejs.org/docs/latest-v24.x/api/diagnostics_channel.html#http),
  which is experimental; served-build tests (and the deploy probe of `//admin`) catch a break
  after a Node upgrade. Node's own parser errors (400/431) carry no application content and
  are not covered. Nothing in the app is framed: the guided tour, About
  and dialogs render inside top-level pages, and backups and reports download as files.
  This is anti-clickjacking hardening for `/admin` and the editors, not a full CSP;
- no public internet exposure;
- no outbound tracker call; the browser opens the [bug-report link](#bug-report-link-d-170) (D-170);
- secrets in environment/secret store, not source control;
- least-privilege application database account;
- source/evidence directories ignored by Git;
- no real customer data in committed fixtures unless explicitly sanitized/approved;
- server-side validation for every mutation;
- project isolation enforced in database constraints.

<a id="bug-report-tracker-d-151"></a>

## Bug-report link (D-170)

The header button opens a prefilled new-issue page in the reporter's browser with their own
GitHub account ([ADR-091](adr/ADR-091-bug-report-prefilled-github-link.md)). No token is needed
and the server makes no outbound tracker call.

`SCOPESIGMA_BUG_REPORT_URL` is optional; unset, empty or whitespace uses
`https://github.com/Ullrich-Labs/ScopeSigma/issues/new`. Compose passes it without a default.
A custom URL must be absolute HTTPS, have a hostname, no username/password or fragment, and
be at most 500 characters, also after percent-encoding. Invalid configuration logs `bug.report_configuration_invalid`
once at startup, without the value, and hides the button. The URL is public, not a secret.
Recreate the runtime after changing the environment; restarting alone retains old values.

Operators must delete old `SCOPESIGMA_BUG_REPORT_*` lines from private environment files
and old pass-through entries from private Compose overrides (retain only the new URL if needed).
Revoke any former tracker token. Legacy non-empty settings trigger one
`bug.report_configuration_deprecated` startup warning; values are never logged.

The issue template includes only app version/revision, view, browser family/major and window
size. Optional diagnosis download uses the existing export for the last 30 minutes, all levels
and both sources. The file contains action names, project ids, profile names and error codes;
no field values. The reporter chooses whether to attach it on GitHub. A restricted network
may block the new tab, which the browser shows directly.

## Future authorization

Planned roles, not V0:

```text
System Administrator
Project Administrator
Estimator/Editor
Reviewer/Approver
Viewer
Customer Viewer
```

View profiles and authorization remain separate. Users may switch what permitted detail they see; they may not self-elevate permissions.

## SharePoint role after V0

Appropriate future content:

- imported Excel workbooks;
- controlled phase exports;
- issued baseline/delta reports;
- offers/change orders;
- requirements/supporting documents.

Inappropriate:

- live relational work-package rows as documents/lists;
- one live file per concurrently edited project;
- sole backup location;
- formulas/baselines stored only in a file.

## Portability

The initial internal release platform is the Dell Linux host (D-079 /
[ADR-039](adr/ADR-039-dell-linux-release-and-production-runtime.md), amending D-063 /
ADR-031). Linux x86_64 remains the verified production and release-bundle platform.
D-171 / [ADR-092](adr/ADR-092-local-deploy-on-any-docker-host.md) adds local source-checkout
deploys on Docker hosts, including Windows Docker Desktop with Linux containers.
Windows local deploy is **NOT VERIFIED** until the owner's Windows Docker Desktop test passes.

Keep deployment as the ScopeΣ application image plus PostgreSQL, coordinated by
Docker Compose. Agent tooling stays on Linux; no macOS support is claimed.
Microsoft integrations remain adapters around identity and documents, not dependencies
of the core domain.

## Super admin password (install-time, ADR-053)

Super admin starts disabled. Whoever installs or operates the instance enables it
without an owner database connection. Run privately in the intended checkout:

```text
docker compose --profile tools run --rm --no-deps --pull never operations pnpm admin:password hash
```

The helper needs no database. It reads the password twice without echo on a TTY,
or one line from stdin for automation, requires 15–256 characters after NFC
normalization, and prints only `SCOPESIGMA_ADMIN_PASSWORD_HASH=<value>`. Use a private
terminal and private local logging configuration; `--rm` cannot erase output forwarded
by a remote log driver. Never supply the password in argv or put it in chat, logs,
files or Git. Store the generated assignment privately in `.env` or the deployment
configuration. Treat the hash as confidential: it permits offline guessing and is
visible in `docker inspect`. The format is fixed scrypt N=2^17, r=8, p=1; other
parameters or noncanonical encodings disable the capability.

**Enable:** first configure private random values for all three database passwords
as above, then run the reviewed migrate image to provision the roles. Generate a
hash, set it privately, and check the dedicated purge login and its exact grants
without printing connection strings or credentials:

```text
docker compose --profile tools run --rm --no-deps --pull never operations pnpm exec tsx -e 'import { verifyPurgeRecoveryRole } from "./scripts/ops/database-recovery"; import { purgeRoleConnection } from "./scripts/ops/application-role"; (async () => { try { await verifyPurgeRecoveryRole(purgeRoleConnection(process.env.DATABASE_URL!)); console.log("Purge connection and grants PASS"); } catch { console.error("Purge connection or grants FAILED"); process.exitCode=1; } })()'
```

This checks the `PURGE_DB_USER`/`PURGE_DB_PASSWORD` provisioned by migrate. Any
explicit runtime `PURGE_DATABASE_URL` must use those credentials and target the
same host (case-insensitive), port (default 5432), and database as runtime
`DATABASE_URL`. Every query/connection option must be identical in both URLs;
unilateral host, port, dbname, service, options, SSL or other overrides fail closed.
When changing destinations, move both URLs together (pilot’s application URL is
`PILOT_DATABASE_URL`). Recreate the runtime with exactly:

```text
docker compose up -d --no-deps --no-build --pull never pilot
```

**Rotate or hand over:** the new operator generates a fresh hash and replaces the
assignment, then runs the same recreation command. Verify the old password fails,
then verify the new password works. **Disable:** remove/empty the assignment and
run the same recreation command; verify the old password fails and the Admin page
shows disabled. `docker compose restart` retains the old environment and does not
apply configuration changes. Shell exports override `.env`; unset stale overrides
privately before recreation. All sessions are revoked by restart/recreation. Do not
recreate PostgreSQL during these operations.

Open About → Super admin, enter the admin password, and set Your name. The password
is cleared after the login request. A random bearer session lives only in page
memory and is lost on reload; the server stores only its SHA-256 digest. Leave super
admin revokes it. Sessions expire after 15 minutes idle or 60 minutes absolute;
at most 16 sessions live in one process. This is a shared secret, not authentication,
an account or named-user authorization.

Three failed password logins from one client in a rolling 15 minutes block that
client. Five failures server-wide cause a global temporary lockout (429/Retry-After) for every client
([why this matters](#super-admin-can-be-locked-out-from-the-network)). Existing sessions remain usable. Restarting the app
clears a lockout and all sessions. Login verification is serialized, with four
waiting requests and a ten-second queue deadline; a busy response asks for retry
in five seconds. Login JSON is limited to 4 KiB. Invalid hash configuration or a
missing purge connection disables the capability without exposing the value.
Destination/options mismatch reports `PURGE_CONNECTION_MISMATCH`; production
rejects an empty or published local purge password with
`PURGE_CONNECTION_DEFAULT_PASSWORD`. Both appear as disabled configuration in the
Admin page, without a URL or credential.

Hide a project in the workspace before purging. Review its counters/baselines and
type its exact unique code. Before capture, purge acquires/pings the dedicated
connection and checks that both connections report the same `current_database()`.
Connect, authentication or timeout failure returns 503
`PURGE_CONNECTION_UNAVAILABLE`: nothing was deleted and no backup was taken.
Purge holds that connection with an error listener while creating a full backup with serialized capture,
independently verifies checksum/size/manifest, and rechecks the session before
invoking the bounded database function. If the held connection fails during backup,
it is discarded and the request returns `PURGE_CONNECTION_UNAVAILABLE`: nothing
was deleted, and any retained backup is named. A competing purge or backup returns
409 `BACKUP_BUSY` and asks the operator to wait and retry. A backup failure or expired/revoked session
deletes nothing. Database failures retain the verified backup. Check the purge log
after a lost response. Pre-purge dumps and metadata follow the retain-all policy.

The application role has no DELETE, TRUNCATE or purge-function EXECUTE. The dedicated
purge login alone has EXECUTE (besides the function owner). Its credential can be
used directly with fabricated backup metadata; the HTTP path enforces verification.
Runtime code execution holds both credentials and the session store (ADR-053's
accepted limit). Child PostgreSQL/backup tools receive neither the admin hash nor
`PURGE_DATABASE_URL`. Caddy redacts Authorization; never add secret-bearing logs.

0014 backups contain the purge log and hidden projects, with no admin secret.
Recovery locks down PUBLIC CONNECT/TEMP and the restoring owner's default function
EXECUTE **before** pg_restore, then verifies both restricted roles. Follow
[RECOVERY_RUNBOOK.md](operations/RECOVERY_RUNBOOK.md) for historical schema branches. An image
rollback to any pre-0014 image after this migration requires restoring the
pre-deploy backup with owner approval. The exact schema checks run only in the backup, restore and
verification scripts; the served runtime does not check the schema at startup, so an old runtime
image would start against the new schema.

Before running examples, replace angle-bracket placeholders with the installation values
kept in the private site record (available to the operator).

Public source distribution uses the [public snapshot procedure](operations/PUBLIC_SNAPSHOT.md).

Site-specific values for the production installation are kept in the private site record (SITE_PRIVATE.md in the private repository)

The first start after upgrading removes download archives kept by older versions
(duplicates of retained dumps); retained `.dump` and `.dump.json` files remain.

Declared oversized POST/PUT/PATCH/DELETE bodies are rejected by the Node preload
with JSON 413, no-store and connection close before Next dispatch. Proxy host
validation remains enabled for APIs. Next 16.4.5 `next-server.js` clones request
bodies before proxy execution and uses `proxyClientMaxBodySize`; chunked requests
without Content-Length retain that global buffering ceiling (20 MiB + 64 KiB)
before the route's smaller streaming cap. A second data listener could steal data
from Next, so the preload does not consume chunked bodies.

Run `scripts/dev/hardened-release-smoke.sh` from a task checkout to check real
release Dockerfile targets using the exact release Compose template. It holds the
shared gate lock, creates a unique `scopesigma-dev-hardening-smoke-*` project with
synthetic data and a loopback port in 3401–3499, checks migration, health, browser
CSP, configured admin login, full browser backup, stream cleanup, stale archive
pruning on restart, hardened operations backup and verified restore into a separate
disposable database. Its NOT-A-RELEASE images and volumes are removed on exit;
logs stay in `reports/private/hardened-release-smoke-*.log`.

## Diagnosis log (D-165 / ADR-087)

The server writes warning/error events as one JSON object per stdout line. Info/debug
stdout is off until the verbose control in #112. Messages come from a fixed action
catalogue; error messages, bodies, concrete URLs and query strings are never recorded.
The bounded asynchronous buffer holds at most 5,000 events during database outages.

`diagnostic_events` retains seven days with a 100,000-row target. Its optional
`subject_project_id` is a diagnostic fact; project purge leaves these rows intact. The argument-free
`SECURITY DEFINER` function `diagnostic_events_prune()` runs at startup, every ten
minutes and after 10,000 inserts; it always preserves the newest database-start
observation for restart detection. Every display read applies its own seven-day cutoff.
The application role can SELECT/INSERT and execute this bounded function, but cannot
UPDATE/DELETE/TRUNCATE the log. This is operational data, outside project history.

Backups pass `--exclude-table-data=public.diagnostic_events`: schema is preserved,
contents are excluded. Recovery manifests allow only that exact table in
`excludedTableData`, omit those rows from stored-fact fingerprints, and explicitly
require the restored table to exist and be empty. Older manifests parse the absent
field as an empty list and keep their original checksum. Project exports are unchanged.

Diagnostics reliability (#111): batch retries ignore already committed event ids and
count only newly inserted rows toward pruning. The diagnostic write sink keeps its own
5-second statement limit. Pruning has a separate maintenance connection with a
60-second statement limit and 500 ms lock limit, allowing backlog deletion without
occupying an application request connection or its 15-second statement budget. The database probe has a dedicated
connection pool (5-second statement limit) and reads the persisted observation only on its first successful tick.
The observation lookup has a partial `(time DESC, id DESC)` index. Status reads keep
server start and verbose state available during outages, with null database start and
the last successfully read restart history held in process memory (null until a successful
read finds a restart). This last-known value can be stale during an outage; the next
successful read refreshes it, including clearing history outside retention. Event cursors preserve PostgreSQL microseconds; `level` accepts repeated
parameters and comma-separated lists. Health/status polling is debug-level (off until
verbose support). Backup lifecycle events cover downloads and pre-purge capture plus verification;
`backup.finished` with outcome `ok` means verification succeeded. Verification failure
produces exactly one failed completion; capture contention produces warning/rejected,
consistent with the retryable service response.
Validation rejected before capture has no backup completion event. Normal HTTP server
shutdown enters a terminal state: it stops diagnostic timers, waits for an already active
write and closes the three pools with a total 1.5-second budget. No new flush, batch,
prune or pool acquisition starts after shutdown begins, even if an active insert finishes
after the deadline. Queued events that have not started writing remain unwritten at exit. Mapped 5xx errors retain only sanitized error fields in request-local
context; neither response bodies nor exception messages enter the log.

### Browser diagnosis and verbose logging (D-165, #112)

`POST /api/diagnostics/client-events` requires same-origin JSON, strict catalogue fields, at most 32 KiB / 50 events. Limits are 450 events/client and 600/server per sliding minute; refused batches store nothing, with one rate-limit warning per wall minute. No IP or full User-Agent enters the log; browser is family plus major. Beacon batches have no actor. `POST /api/diagnostics/verbose` accepts strict `{on:boolean}`, at most 1 KiB, 10 changes/client and 30/server per minute, no profile required. Valid attribution headers are optional on both routes. Verbose resets after restart, re-enabling restarts 30 minutes, and expiry emits one off event. Warnings/errors always reach stdout; info/debug reach stdout only while verbose is on. Debug is stored only while on. Render errors are recorded as `client.render_failed` by `src/app/error.tsx` and, for root-layout failures, by `src/app/global-error.tsx`, which installs capture itself. The bug-report action is `bug.report_link_opened` (D-170). These limits and names are recorded in ADR-087's 2026-11-15 amendment (#199). `GET /api/diagnostics/counts` reads error/warning counts for 24 hours with retention applied, returning 503 when unavailable. All responses are no-store.

### Diagnosis C: restart visibility, export and bug reports (#113)

The restart fact in the workspace status bar, dismissible workspace warning and persistent Diagnosis-page warning are visible for 24 hours (allowing five minutes future skew). They stand in for the skipped L-13a alert; no separate notification service is introduced. Status polls every 60 seconds and on window focus. Dismissal applies to one restart per browser, with an in-memory fallback on storage failure.

`GET /api/diagnostics/export` accepts the same filters as events, without a cursor. It always applies seven-day retention, selects the newest 50,000 matches, and emits them oldest first as UTF-8 JSON Lines with only ADR-087 decision-2 keys in order. Null and empty-string fields are omitted. The response is no-store, an attachment named `scopesigma-diagnostics-YYYYMMDDTHHMMSSZ.txt`, with `X-Diagnostics-Count`; `X-Diagnostics-Cut: 50000` appears only when capped and prompts a notice in the page. The count, cut and the oldest and newest kept entry are read first in one statement; the body then streams in keyset batches of at most 1,000 rows between the oldest and newest kept entry, selecting only the decision-2 columns, so a download holds one batch in memory and no database connection between batches (#200). Newer entries are outside that range and never emitted; an entry committed late inside it is never emitted beyond the count; entries that expire or are pruned mid-download are left out, and a database failure mid-download aborts the response and is logged as an error `http.request` event, as is a failure mid-download of a backup.

The bug-report dialog offers a diagnosis download for the last 30 minutes, all levels and both sources. The user may attach the JSONL file on GitHub; the server sends nothing there. The restart indicator reuses the capture module’s status read every 60 seconds and on window focus, retaining the last successful value on failure (D-170).
