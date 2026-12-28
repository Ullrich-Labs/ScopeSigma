# Continue ScopeDelta on Linux

The owner requested commit/push and a complete working-data handoff on 2026-10-03.
This is development continuation, not pilot launch or final V0 acceptance. On
2026-10-17 the Dell Linux host became the initial release platform (D-079 /
[ADR-039](../adr/ADR-039-dell-linux-release-and-production-runtime.md)); Windows and macOS
are NOT VERIFIED for current revisions.

## What Git delivers

- Pull `main` from `https://github.com/Ullrich-Labs/ScopeSigma.git`. The application,
  migrations, tests, operating guides, sanitized evidence and existing work-goal
  document are versioned. The work-goal document is unchanged historical background,
  not current implementation or acceptance authority.
- The same clone/pull includes `handoff/ScopeDelta-handoff-20261003.tar.gz` and
  its `.sha256` file. No separate transfer is needed. The owner explicitly approved
  delivery of this checkpoint in the existing private repository under D-067 /
  [ADR-034](../adr/ADR-034-git-delivered-linux-handoff.md).
- The archive contains the verified database pair captured at **2026-10-03
  19:08:36 UTC**, prior private backups and evidence, original inputs, useful local
  scratch files and a checksum inventory. Runtime credentials and a redundant Git
  bundle are excluded; `.env.example` supplies compatible local settings.
  Dependencies, generated build caches,
  Docker image layers and disposable verification database volumes are rebuildable
  and excluded. The Windows originals and existing volumes are retained.

The Git package record describes this
archive. It supersedes the separate-transfer instructions in the historical
delivery record, which still identifies
the committed application and database checkpoint. Historical verification
manifests retain their actual source metadata. Packaging is not a new test run.

## Restore the working data on the destination

**Historical checkpoint procedure (2026-10-03):** the steps below describe the
Windows-to-Linux handoff with its then-current code and local defaults. For current
revisions use the [isolated development setup](../operations/ISOLATED_DEVELOPMENT_ENVIRONMENT.md)
and [recovery runbook](../operations/RECOVERY_RUNBOOK.md); current restore tooling refuses the
published purge password in `.env.example`. Do not replay these defaults on the Dell
release instance.

**Starting state:** a Linux computer with Git, Docker Engine with Compose v2,
`tar` and `sha256sum`; Docker can run Linux containers. Use a private local folder
and a new clone, or first confirm an existing checkout is clean. Allow 20–40 minutes
for the first build/restore, depending on downloads and the computer. Do not edit
the Windows database after the transferred checkpoint if Linux is to take over.

1. Check `docker version`, `docker compose version`, architecture and free disk
   space. Check existing containers and port 3000 before starting anything.
   **Expected:** a working Linux-container engine and no conflict with another app.
   Record the actual Linux distribution, architecture and Docker versions privately.
2. Clone the repository to a new directory, or use `git pull --ff-only` in a clean
   existing checkout. Do not reset, clean or overwrite another checkout.
   **Expected:** `main` includes `handoff/`, the delivery records and this guide.
3. From the repository root, verify and extract into a new ignored directory:

   ```sh
   (cd handoff && sha256sum -c ScopeDelta-handoff-20261003.tar.gz.sha256)
   # Continue only if the checksum passes.
   umask 077
   mkdir -p reports/private
   mkdir reports/private/git-handoff-20261003
   # Stop if that destination already exists; choose another empty directory.
   HANDOFF="$PWD/reports/private/git-handoff-20261003"
   tar -xzkf handoff/ScopeDelta-handoff-20261003.tar.gz -C "$HANDOFF"
   (cd "$HANDOFF" && sha256sum -c SHA256SUMS)
   ```

   **Expected:** every check is OK. Stop on a mismatch; do not edit manifests.
4. From the repository root, copy the extracted `private/` contents into the
   checkout, preserving files and refusing overwrites. For a fresh clone:

   ```sh
   cp -a -n "$HANDOFF/private/." .
   test ! -e .env || { echo 'Existing .env: review it before continuing.'; exit 1; }
   cp .env.example .env
   chmod 600 .env
   ```

   **Expected:** private inputs and evidence are present in their ignored locations;
   no source import is needed. `.env` is private. The original workbook remains
   read-only. A clean Git status is expected. The `latest-database/` pair in the
   archive is also present under `reports/private/backups/linux-handoff-20261003/`.
5. Build the recovery tools and start **only** PostgreSQL. Do not start an empty
   application or run migrations against the restored data as a substitute for restore.

   ```sh
   docker compose build operations
   docker compose up -d --wait postgres
   ```

   The container's application user has UID 1000. Ensure that UID can read the
   checkout and write `reports/private/backups/` on this Linux host. Do not use
   world-writable permissions or recursively change unrelated directories. If
   host ownership differs, resolve the specific bind-mount permissions before use.
6. Restore the checkpoint into a **new** database. The filename below is recorded
   in `HANDOFF.json`. Use an unused `scopedelta_restore_` name; never drop an
   existing database or reuse a failed target. This command deliberately uses
   `operations`, so the target is the new Linux working PostgreSQL instance.

   ```sh
   docker compose run --no-deps operations pnpm db:restore -- \
     /backups/linux-handoff-20261003/scopedelta-2026-10-03T19-08-36-050Z-01a1032b-0f53-7094-a66d-de0836deb6d7.dump \
     --database scopedelta_restore_linux_20261003_handoff
   ```

   **Expected:** `status: PASS`, 36 tables, seven baselines and 25 comparison
   reports for this recorded checkpoint, matching its manifest fingerprint. Keep
   the receipt and both backup files. The restore provisions the restricted app
   role and refuses existing targets. These counts describe the checkpoint, not
   a permanent constraint on later work.
7. Privately set `POSTGRES_DB=scopedelta_restore_linux_20261003_handoff` in `.env`
   (or the actual successful target). Record the checked-out commit as
   `SOURCE_REVISION` and the actual clean/dirty state as `SOURCE_DIRTY`. Keep all
   other connection/identity settings from `.env.example` unless you deliberately
   configured different destination credentials. Start only the app:

   ```sh
   docker compose up -d --no-deps --build --wait app
   ```

   **Expected:** a healthy application at `http://127.0.0.1:3000/`, connected to
   the verified restored database. Keep the application port on loopback; trusted-LAN
   access goes only through the reviewed Caddy route (D-079).
8. Check `/api/health` for HTTP 200 and database available. In the app, confirm six
   existing projects in **PROJECT** in the top header and keep **View** selected.
   Inspect an existing baseline pair on the **Baselines** tab, then use **Download
   backup** beside the appearance selector. **Expected:** saved history is present
   and a fresh archive downloads. Keep the new Linux checkpoint and record actual
   startup/download results; this is new-host verification, not a repeat of the
   accepted M4A–M6 scripted guides.

On failure, stop at that step, record the step/time/expected and actual result and
retain private logs, files and any new database. Do not overwrite backups, reset
Git, re-import `M5-SOURCE-REVIEW` or repeat B01–B08. Fix the specific host/startup
problem before consequential edits. The restore command's refusal is a safeguard.

## Resume work

Read `AGENTS.md`, the authority document, project plan, M7 release matrix, delivery
record and release approval package. Continue M7 closure and bounded pilot planning.
Policy A and the requesting owner's responsibility are approved; independent
routine storage is deferred, coverage/host arrangements and pilot details remain
open. The owner-approved Git checkpoint is a one-time off-device copy once pushed
and retrieved; it does not establish recurring backup coverage.
Linux verification does not automatically expand release support or approve V0.
Original non-censored validation remains `PENDING_REFERENCE` under ADR-024.
Phase-distribution rules and simpler audience views stay deferred.

Treat Windows and Linux as independent databases after restore. There is no
database synchronization or automatic merge. Choose one working copy and keep
checkpoint provenance clear before resuming edits.
