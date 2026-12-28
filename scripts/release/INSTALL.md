# Install ScopeΣ

This guide accompanies the signed ScopeΣ **v0.8.4** bundle for an Intel or
AMD 64-bit processor (`linux-amd64`). Use [Install](#install) on a Linux
server or [Install on Windows with Docker Desktop and WSL 2](#install-on-windows-with-docker-desktop-and-wsl-2)
for a fresh localhost installation on Windows.

> [!WARNING]
> The bundle defaults to unprotected local mode. Run this mode only on a
> network you trust and keep it off the public internet. Anyone who can reach
> the app can access projects, including hidden projects. Plain HTTP sends
> data without encryption. Microsoft Entra ID sign-in requires separate
> setup. Keep protected backups on another device.

## Before you start

The v0.8.4 bundle uses PostgreSQL 19.0.
For an existing v0.4.x installation, read
[Update an existing release installation](#update-an-existing-release-installation).

Use a Linux account that can run Docker commands. Docker runs the application
and database in separate containers, which are isolated running environments.
Docker Compose starts and stops those containers together. Install Docker
Engine 24 or later and the Compose plugin 2.24 or later if they are missing.
You need at least 12 GiB free both where you install ScopeΣ and where Docker
stores its data, plus space for the downloaded bundle, a temporary copy and
the unpacked files. On a Linux server, see
[Install Docker Engine](https://docs.docker.com/engine/install/) and
[Install the Docker Compose plugin](https://docs.docker.com/compose/install/linux/).

## Verify and unpack a Linux release

Start here for both a fresh install and an update. Use this procedure before
opening any file inside the archive, running Docker commands or taking an
update backup. It requires Bash, OpenSSL, GNU coreutils and tar.

1. Ask the publisher for the 64-character SHA-256 public key fingerprint
   through an independent channel you already trust, such as a known contact
   in your organisation or an in-person handoff. On your first signed update,
   use the same process to establish trust. Save the confirmed fingerprint in
   your private operator record for later releases. Confirm any key change
   with the publisher through that channel before replacing the saved pin.
2. Obtain `publisher.pem` from the publisher or your trusted release record.
   Obtain the standalone `verify-release-bundle.sh` from the publisher or an
   independently trusted copy of the source repository. Keep both in a
   directory you control, outside the download directory. Ask the publisher
   to confirm the verifier revision through the same independent channel
   when you set up that source for the first time.
3. Open Bash and create a private download directory.

   ```bash
   BUNDLE_DIR=$(mktemp -d "$HOME/scopesigma-bundle.XXXXXX")
   printf '%s\n' "$BUNDLE_DIR"
   ```

   Download the archive `scopesigma-v0.8.4-linux-amd64.tar.gz`, its
   `.sha256` checksum and its `.sha256.sig` signature from the
   v0.8.4 release in the `Ullrich-Labs/ScopeSigma` repository. If your
   GitHub account lacks release access, obtain the same three files from
   the publisher. Save them together in the directory you created. From
   another computer, you can use `scp` to copy them to a Linux server.

   **Only on Windows (WSL)**, open the WSL download directory in File
   Explorer and move the files there.

   ```bash
   explorer.exe "$(wslpath -w "$BUNDLE_DIR")"
   ```
4. Set these four values. Replace the path and fingerprint placeholders
   with your trusted values.

   ```bash
   ARCHIVE='scopesigma-v0.8.4-linux-amd64.tar.gz'
   VERIFIER='/path/to/trusted/verify-release-bundle.sh'
   PUBLISHER_KEY='/path/to/trusted/publisher.pem'
   PUBLISHER_FINGERPRINT='REPLACE_WITH_TRUSTED_SHA256_FINGERPRINT'
   VERIFIED_BUNDLE_DIR=$(bash "$VERIFIER" "$BUNDLE_DIR/$ARCHIVE" \
     "$PUBLISHER_KEY" "$PUBLISHER_FINGERPRINT")
   ```

   On success the verifier reports the publisher and archive checks and
   unpacks into a new private directory. Use `VERIFIED_BUNDLE_DIR` in the
   same Bash session. If verification fails or an asset is missing, stop.
   Resolve the mismatch with the publisher and repeat verification before
   continuing.

## Install

1. Complete [Verify and unpack a Linux release](#verify-and-unpack-a-linux-release).
2. Check Docker and available disk space.

   ```bash
   cd -- "${VERIFIED_BUNDLE_DIR:?Verify and unpack the release first}" &&
     docker info --format 'Docker Engine {{.ServerVersion}}' &&
     docker compose version &&
     df -h "$HOME" "$(docker info --format '{{.DockerRootDir}}')"
   ```

   **What you should see** — The Docker and Compose versions and at least
   `12G` under `Avail` where you will install and where Docker stores its data.
   If you plan to install elsewhere, also run `df -h` with that disk's path.

3. Decide your answers before starting the installer.

    - Decide who may open ScopeΣ. **Only this server:** choose `localhost`
      as the host and use the first command in step 5. **Other computers on
      your trusted network:** choose the server name or IPv4 address people
      will type in the browser and use the second command in step 5. The
      `--bind-address` value is what lets other computers connect:
      `127.0.0.1` accepts only this server, `0.0.0.0` accepts the network.
    - Choose an unused HTTP port, the number after the colon in the web
      address. Press Enter for the default `8080`. You do not need to check
      it yourself: if another program already uses the port, the installer
      stops with `TCP port … is already listening` before changing anything,
      and you run it again with another number such as `8081`.
    - Choose a new installation folder. Press Enter for `scopesigma`
      under your home folder, if it does not exist yet.
    - Choose whether to install fictional sample projects. Press Enter
      for `yes`, or type `no` for an empty installation.

    **What you should see** — You have a host, an unused port, a new folder
    and a choice about sample projects ready for the installer prompts.

4. **Only for access from other computers.** Make sure they can reach the
    server: if people will type a server name, it must be set up in your
    network's DNS (the service that translates names to IP addresses), and
    the firewall must allow the chosen port for trusted devices only. The
    installer changes no DNS, firewall rules or packages; ask your network
    administrator if you are unsure. Skip this step for `localhost`.

    **What you should see** — You know the name or address and the port are
    reachable from a trusted computer (or you chose `localhost`).

5. Run the installer with the command for your choice from step 3.

    Only this server:

    ```bash
    cd -- "${VERIFIED_BUNDLE_DIR:?Verify and unpack the release first}" &&
      ./install.sh --bind-address 127.0.0.1
    ```

    Other computers on your trusted network:

    ```bash
    cd -- "${VERIFIED_BUNDLE_DIR:?Verify and unpack the release first}" &&
      ./install.sh --bind-address 0.0.0.0
    ```

    For a second copy on this server, add a different project name, such as
    `--project-name scopesigma2`, to the command, and answer the prompts with
    a new installation folder and a different free port.

    **What you should see** — The first question is
    `Hostname or IPv4 address users will type:`. When the installer finishes,
    it prints a line such as `ScopeΣ is ready: http://localhost:8080` using your
    answers, the installation folder, and the commands for later use.

6. Open the printed web address in your browser. For `localhost`, open it
    on the server itself.

    **What you should see** — The ScopeΣ page opens. If you chose sample
    projects, you can select them from the project list.

## Install on Windows with Docker Desktop and WSL 2

1. In Windows, [install WSL](https://learn.microsoft.com/en-us/windows/wsl/install)
   with an Ubuntu distribution if you do not have one. Run `wsl --list --verbose`
   in PowerShell and check that the distribution you will use shows version 2.
2. Start Docker Desktop in Linux container mode. In **Settings → General**,
   select **Use the WSL 2 based engine** if it is shown. Under
   **Settings → Resources → WSL Integration**, enable integration for your
   distribution and apply the change. See [Docker Desktop WSL setup](https://docs.docker.com/desktop/features/wsl/).
3. Open that distribution's terminal. Run the checks below in WSL Bash.
   They use Docker's `default` context, which the installer also selects.

   ```bash
   uname -m
   docker --context default info --format 'Docker Engine {{.ServerVersion}}'
   docker --context default compose version
   df -h "$HOME"
   ```

   Expect `x86_64`, Docker Engine 24 or later, Compose 2.24 or later and at
   least 12 GiB free for the installation. Allow extra space for downloads
   and unpacking. If the installer cannot see Docker's data directory,
   check separately that Docker Desktop has at least 12 GiB available
   on the disk where it stores its Linux containers and images.
4. In the same WSL Bash session, [verify and unpack the release](#verify-and-unpack-a-linux-release).
   Keep the download and installation folders under your WSL home directory.
5. Run this command in WSL Bash. It installs an empty instance reachable
   from this Windows computer at `http://localhost:8080`.

   ```bash
   cd -- "${VERIFIED_BUNDLE_DIR:?Verify and unpack the release first}" &&
     ./install.sh --yes --hostname localhost --port 8080 \
       --bind-address 127.0.0.1 --install-dir "$HOME/scopesigma" \
       --project-name scopesigma --no-demo
   ```

   Choose an unused port, a new directory and a distinct project name if
   you already have a copy. When the installer prints the ready address,
   open it in your Windows browser. Run the later Compose commands from
   the same WSL distribution.

To update an installation made this way, follow
[Update an existing release installation](#update-an-existing-release-installation)
in the same WSL Bash session. The updater is verified on Windows only with
Docker Desktop's WSL 2 engine, run from a WSL 2 distribution. It refuses
other Docker engines inside WSL, WSL 1 and Docker Desktop on Linux.

## Unattended installation

The [Windows example](#install-on-windows-with-docker-desktop-and-wsl-2)
also works from a verified bundle on a Linux server for local-only access.
`--yes` skips the prompts. Set `--hostname` (or
`SCOPESIGMA_INSTALL_HOSTNAME`) to the exact host users will enter.
`--port` sets the HTTP port, `--bind-address` controls which interfaces
accept connections, and `--install-dir` must point to a new directory.
`--project-name` names the instance's Docker resources. Choose `--no-demo`
for an empty instance or `--demo` for sample projects. Run
`./install.sh --help` for defaults and environment-variable equivalents.

## Start and stop

Use these commands for a healthy installation. After a `STOPPED_*` update
outcome, leave the application stopped and follow the troubleshooting table.

1. Enter the installation folder. If you chose a different folder, replace
   the example path with the one printed at install time. Use this folder for
   all commands below except where the update steps say otherwise.

   ```bash
   cd "$HOME/scopesigma"
   ```

   **What you should see** — The terminal prompt returns without an error.

2. Stop ScopeΣ.

   ```bash
   docker compose stop
   ```

   **What you should see** — Docker reports `Stopped` for the app and database.

3. Start ScopeΣ when you need it again.

   ```bash
   docker compose start
   ```

   **What you should see** — Docker reports `Started` for the app and
   `Healthy` for the database.

4. Check that the app is ready before opening your saved address.

   ```bash
   docker compose ps
   ```

   **What you should see** — The app row says `(healthy)`. If it says
   `(health: starting)`, run the command again after a few seconds.

## Configuration

The hidden file `.env` in the installation folder holds private settings,
one `NAME=value` per line. Keep it private. Docker Compose reads it when it
creates the app container. If you set Docker Compose or ScopeΣ settings in
the terminal earlier, close it and open a new terminal so Compose uses the
settings in this file.

| Choice at installation | What it controls | Recommended value and how to change it |
|---|---|---|
| Hostname or IPv4 address | Which browser address the app accepts | `localhost` for this computer, or the exact private name or address that users will type. Set `SCOPESIGMA_ALLOWED_HOSTS` to that one value in `.env`. Leave out the scheme, port and path. |
| HTTP port | Which numbered door the browser connects to | `8080` if free. Set `SCOPESIGMA_PORT` in `.env` and use the new number in your web address. Port 3000 is reserved. |
| Installation directory | The folder holding the settings and startup files | A new `$HOME/scopesigma` folder. Keep that folder and its records together. If you need to relocate it, take a checked backup first and ask an administrator to plan the move. |
| Demo data | Adds fictional projects to explore | `yes` for learning, `no` for an empty instance. This choice only applies during installation. To get an empty instance later, make a separate installation. |
| `--project-name` | Names this instance's Docker resources, including its saved data | Keep `scopesigma` for one instance. Use another lowercase name at install time for a second instance. Leave the saved `COMPOSE_PROJECT_NAME` alone afterwards. Changing it points Compose at a different set of resources and prevents normal updates. |
| `--bind-address` | Controls which network connections can reach the app | Use `127.0.0.1` for this computer only. Use `0.0.0.0` only on a protected private network with access restricted to trusted devices. Change `SCOPESIGMA_BIND_ADDRESS` in `.env`. |

| Other `.env` setting | What it controls | Recommended value and how to change it |
|---|---|---|
| `SCOPESIGMA_TIME_ZONE` | The time zone used in the names of backup files downloaded from the app (for example `ScopeSigma-2026-11-18-1430-….tar.gz`). It does not change times shown in the app. | Keep `UTC`, or change it to a region and city such as `Europe/Berlin`. |
| `SCOPESIGMA_ADMIN_PASSWORD_HASH` | A private encoded password value that enables the super-admin controls | Keep it empty. If you need these controls, follow [Super admin setup](#super-admin-setup) to generate the value privately. Clear it again to disable the controls. |
| `SCOPESIGMA_BUG_REPORT_URL` | Where **Report a bug** opens | Leave it unset to use the project issue page. To change it, remove the leading `#` and set an HTTPS address without credentials or a fragment. |
| `SCOPESIGMA_TRUSTED_PROXIES` | Which intermediaries the app trusts to tell it where requests came from | Leave it unset or empty. If an administrator has put a reverse proxy in front of the app to handle HTTPS, ask them to set the exact proxy IP in `.env`. |
| `POSTGRES_PASSWORD`, `APP_DB_PASSWORD`, `PURGE_DB_PASSWORD` | Generated passwords used internally by the database and tools | Keep the generated values. Editing just these values can break access to the database. |

Backups go to `<project>_backups` (`scopesigma_backups` by default). A Docker
volume is storage that survives container replacement. Keep the default volume
and use the export steps below to choose where copies go.

1. Edit `.env` from the installation folder. Change only the line you need.
   Keep the contents off screen shares. To save, press **Ctrl+O** and then
   **Enter**. To leave the editor, press **Ctrl+X**.

   ```bash
   nano .env
   ```

   **What you should see** — Nano opens the settings file. After saving and
   leaving, the terminal prompt returns.

2. Apply the changes by letting Compose recreate the app container. Stopping
   and starting the existing container leaves its old settings in place.

   ```bash
   docker compose up -d --no-deps --no-build --pull never --force-recreate --wait app
   ```

   **What you should see** — Docker reports `Recreated`, then `Healthy` for
   the app. Reopen the web address, using the new host or port if you changed it.

## Backups and super admin

1. Take a backup from the installation folder.

   ```bash
   docker compose --profile tools run --rm --no-deps --pull never operations pnpm db:backup
   ```

   **What you should see** — `"status": "COMPLETE"`, with `dumpPath` (the
   saved database file), `metadataPath` (its description and checksum) and
   `sha256` (the fingerprint). Keep the full `dumpPath` for the next step.

2. Save the dump path for the following commands. When asked, paste the
   value from `dumpPath`, starting with `/backups/` and ending with `.dump`,
   without the quotation marks or comma.

   ```bash
   read -r -p 'Dump path: ' DUMP_PATH
   ```

   **What you should see** — The `Dump path:` prompt. After Enter, you return
   to the terminal prompt.

3. Create a new private export folder.

   ```bash
   EXPORT_DIR=$(mktemp -d "$HOME/scopesigma-backup.XXXXXX")
   ```

   **What you should see** — The terminal prompt returns without output.

4. Create a temporary Docker container to read the volume.

   ```bash
   EXPORT_CONTAINER=$(docker compose --profile tools run --detach --no-deps --pull never operations true)
   ```

   **What you should see** — Docker reports `Created` for a container with `operations-run` in its name.

5. Copy the dump to the export folder.

   ```bash
   docker cp "$EXPORT_CONTAINER:$DUMP_PATH" "$EXPORT_DIR/"
   ```

   **What you should see** — The prompt returns without an error.

6. Copy the matching description to the same folder.

   ```bash
   docker cp "$EXPORT_CONTAINER:${DUMP_PATH}.json" "$EXPORT_DIR/"
   ```

   **What you should see** — The prompt returns without an error.

7. Remove the temporary container.

   ```bash
   docker rm "$EXPORT_CONTAINER"
   ```

   **What you should see** — Docker prints the ID of the container it removed.

8. Check the exported dump against the fingerprint printed by the backup command.

   ```bash
   sha256sum -- "$EXPORT_DIR/${DUMP_PATH##*/}"
   ```

   **What you should see** — The fingerprint matches `sha256` in the backup output.
   The end of the line is the path to the exported dump.

9. Copy the export folder to protected storage on another device, such as
   an encrypted external drive. Keep the dump and its matching `.json`
   together. The export folder is the folder containing the path printed
   in step 8.

   **What you should see** — Both files are present on the other device.

10. If you can run commands on the other device, check the dump there too.
    Replace `/path/to/copied.dump` with the path to the copied file ending
    in `.dump`.

    ```bash
    sha256sum -- "/path/to/copied.dump"
    ```

    **What you should see** — The fingerprint matches step 8. If it differs,
    copy the files again and repeat the check.

### Restore check

Use a backup made on PostgreSQL 19 with tools matching the PostgreSQL 19 server.
This check tests the exported files on this server. It restores them into a
separate test database. The app keeps using its original database. Allow extra
disk space for a full database copy.

1. Set the name for the test database from the installation folder, in the
   same terminal where you took the backup.

   ```bash
   RESTORE_DB="scopesigma_restore_$(date -u +%Y%m%dt%H%M%Sz)"
   printf '%s\n' "$RESTORE_DB"
   ```

   **What you should see** — A name starting with `scopesigma_restore_`
   followed by the current date and time.

2. Run the restore check.

   ```bash
   (
      set -o pipefail
      dump_name=${DUMP_PATH##*/}
      tar -C "$EXPORT_DIR" -cf - -- "$dump_name" "$dump_name.json" |
         docker compose --profile tools run --rm --no-deps --pull never -T operations sh -c '
           check_dir="/backups/$2"
           mkdir -m 700 -- "$check_dir" || exit 1
           tar -xf - -C "$check_dir" || exit 1
           DATABASE_ADMIN_URL="${DATABASE_URL%/*}/postgres" \
             pnpm db:restore -- "$check_dir/$1" --database "$2"
         ' sh "$dump_name" "$RESTORE_DB"
   )
   ```

   **What you should see** — `"status": "PASS"` and a `receiptPath` in the
   backup volume. If the check fails, keep both backup files and seek help
   before relying on the backup. To try again, first repeat step 1 so the
   check uses a new name (a reused name stops with `File exists`).

3. After `PASS`, remove the test database from the same terminal.

   ```bash
   docker compose exec -T postgres psql -X -U scopesigma_owner -d postgres -c "drop database \"$RESTORE_DB\""
   ```

   **What you should see** — `DROP DATABASE`.

4. Remove the temporary copies of the dump and its description. The receipt
   stays at the printed path. Your exported files and off-device copies stay
   where you put them.

   ```bash
   docker compose --profile tools run --rm --no-deps --pull never operations \
     rm -- "/backups/$RESTORE_DB/${DUMP_PATH##*/}" "/backups/$RESTORE_DB/${DUMP_PATH##*/}.json"
   ```

   **What you should see** — The terminal prompt returns without an error.

### Super admin setup

Keep the controls disabled unless you need them. From the installation
directory in a private terminal, generate a password hash with this command.

```bash
docker compose --profile tools run --rm --no-deps --pull never operations pnpm admin:password hash
```

Enter a 15–256 character password twice. Put the printed
`SCOPESIGMA_ADMIN_PASSWORD_HASH` assignment in `.env`, keep the hash private
and recreate the app as shown under [Configuration](#configuration).
Open **Help → About ScopeΣ → Super admin** from this computer or over
HTTPS. To disable the controls, clear the value and recreate the app.

## Staffing view

Every project shows a **Staffing** tab calculated from its own work packages; it needs
no server files. Releases before this one read `overview-data.json` and
`timeline-data.json` from a directory named by `STAFFING_EVIDENCE_DIR`. That mount
is retired: the shipped Compose file no longer mounts it and the app ignores the
key. An existing `STAFFING_EVIDENCE_DIR` line in `.env` is harmless; you may delete
it. Keep or archive the evidence directory as you prefer; ScopeΣ no longer reads it.

## Update an existing release installation

To reach v0.4.1 from v0.3.0, ask the publisher for the one-time v0.4.0
cutover procedure first.
v0.5.0 uses PostgreSQL 19, and v0.4.0 and v0.4.1 use PostgreSQL 18. The
updater requires the same PostgreSQL major version. To move from v0.4.x,
install v0.5.0 as a second copy and keep the v0.4.x installation and its data.
Before cutover, open each project on **Scope** and choose **Export → Project file
(.json)**. Confirm each intended project exports successfully. Any
configured-calculator estimate blocks the whole project's export.

1. In v0.5.0, choose **Import project** on **No projects yet**. If a project
   is already open, click **Viewing** to enter **Editing**, then choose
   **Import project…** in the project switcher. Enter and save your name if asked.
2. Select the export and choose **Preview import**. If the project code
   already exists, enter a unique code and choose **Validate changes**.
3. Resolve any remaining errors, acknowledge each warning and enter an
   **Internal reason** if the field is empty. Choose **Import project** and
   check the active scope and totals.

Keep the v0.4.x copy for projects that cannot be
exported and as the record of history, Change Sets, baselines, retired scope
and hidden status. The project file carries active scope, phases, controlled
choices, estimates, allocations, resources and recorded actual effort.
Keep v0.4.x backups for recovery with the matching v0.4.x release.

The updater accepts compatible installations on the same PostgreSQL major
version. v0.5.0 was the first release to use PostgreSQL 19. Check the release
page for tested starting versions, or ask the publisher for the release notes. Keep the existing installation
running and leave its `compose.yaml` untouched. Updating an unprotected local
installation keeps local mode and your existing browser-local edit name.

On Windows with Docker Desktop and WSL 2, run the update steps from the same
WSL 2 distribution you used to install. Before confirming the update, check
that Docker Desktop has at least 12 GiB plus the size of `images.tar` free.
The updater cannot measure free space in Docker Desktop's virtual disk from WSL.

1. Complete [Verify and unpack a Linux release](#verify-and-unpack-a-linux-release)
   for the **new** version before touching the existing installation.
2. Take a backup from the existing installation folder. Replace the example
   path with the one printed when you installed ScopeΣ.

   ```bash
   INSTALL_DIR="$HOME/scopesigma"
   cd -- "${VERIFIED_BUNDLE_DIR:?Verify and unpack the release first}" &&
     cd -- "$INSTALL_DIR" &&
     docker compose --profile tools run --rm --no-deps --pull never operations pnpm db:backup
   ```

   After the backup reports `"status": "COMPLETE"`, keep its full `dumpPath`.
   Continue from step 2 under [Backups and super admin](#backups-and-super-admin)
   to copy out and check the backup, including the restore check.

   **What you should see** — You have the matching dump and description on
   another device, the dump fingerprint matches and the restore check
   printed `"status": "PASS"`.

3. Run the updater from the verified bundle, using the installation path
   you set in step 2.

   ```bash
   cd -- "${VERIFIED_BUNDLE_DIR:?Verify and unpack the release first}" &&
     ./update.sh --install-dir "$INSTALL_DIR"
   ```

   **What you should see** — A plan that begins with `Update` and your
   installed version, for example `Update 0.5.0`, followed by the new version,
   the number of database changes to apply and a prompt to proceed.

4. Read the plan. When you are ready for a brief interruption, type `yes`
   at the prompt and press Enter.

   **What you should see** — The updater prints `SUCCESS:` and a
   `Backup copy:` path. If it prints `STOPPED_*`, leave
   the app stopped and see the table below.

5. Open your usual browser address and check **Help → About ScopeΣ**.

   **What you should see** — The new release label and your existing projects.

6. Copy the updater's backup folder from the printed `Backup copy:` path
   to protected storage on another device. It contains the checked backup
   taken during the update.

   **What you should see** — The dump and its matching `.json` are on the
   other device.

## Uninstall

These steps use Docker's default connection (`--context default`), the same
one the installer used, so they cannot reach a different Docker engine.

1. Enter the installation folder and read this installation's project name
   from its settings file.

   ```bash
   cd "$HOME/scopesigma"
   PROJECT=$(sed -n 's/^COMPOSE_PROJECT_NAME=//p' .env)
   printf 'Project: %s\n' "$PROJECT"
   ```

   **What you should see** — `Project: scopesigma` (or the name you chose at
   install time). If the line after `Project:` is empty, you are not in the
   installation folder: stop and enter the folder printed at install time.

2. Remove the containers and their network. This keeps the database and backups.

   ```bash
   docker --context default compose --project-name "$PROJECT" down
   ```

   **What you should see** — Docker reports `Removed` for the containers and
   network. The web address stops responding.

3. List the saved volumes for this installation.

   ```bash
   docker --context default volume ls --filter "label=com.docker.compose.project=$PROJECT"
   ```

   **What you should see** — `<project>_database` and `<project>_backups`,
   where `<project>` is the name from step 1. The optional
   `<project>_staffing-evidence` volume is empty when Compose uses the
   default Staffing mount. If you see other volumes, stop before deleting anything.

4. **Optional and permanent.** After you have checked your backup on another
   device, delete these two volumes only if you intend to erase this
   instance's data. Run this in the same terminal, right after step 3.

   ```bash
   docker --context default volume rm "${PROJECT}_database" "${PROJECT}_backups"
   ```

   **What you should see** — Docker prints the two volume names it removed.
   You may also remove the empty `${PROJECT}_staffing-evidence` volume
   left by earlier releases with the same Docker command if it was listed. Keep your checked backup, installation files and original bundle if you
   may need to recover the data later.

Docker keeps the ScopeΣ images (several GB). Removing them is optional.

## If something goes wrong

| What you see | What to do |
|---|---|
| Port in use | During install, choose a different unused number at the port question. For an existing installation, change `SCOPESIGMA_PORT` under **Configuration**. |
| Docker says permission denied | Ask the server administrator to grant your account Docker access. Once `docker info` works in your terminal, retry. |
| Step 2 works but the installer cannot reach Docker, or commands show no ScopeΣ containers | Run `docker context show`. A context tells Docker which engine to use. If it is not `default`, run `docker context use default` and retry. |
| The page does not open from another computer | In the installation folder, run `grep -E '^SCOPESIGMA_(BIND_ADDRESS\|ALLOWED_HOSTS\|PORT)=' .env`. For private network access, use bind address `0.0.0.0`, type the exact allowed hostname and port, and check that both devices are on the same private network and the firewall allows the chosen port. |
| Wrong hostname or `403 HOST_REJECTED` | Use exactly the hostname or IP and port printed at install time. To use a different address, change the setting under **Configuration**. |
| Installation directory already exists | Use that folder if this is an existing installation. For a fresh install, choose a new folder. Keep existing data and settings. |
| Not enough disk space | Free safe-to-delete space or ask for a larger disk. Check both the installation and Docker data disks. A warning that Docker's data folder is invisible means you need to check its available space separately. |
| The app did not become healthy | The installer refuses to run again in the same folder after `INSTALL FAILED`. Keep the folder. Use the logs command below and share the relevant error with your administrator, leaving out private settings and data. To try again with a separate test copy, use a new folder, a different port and a new `--project-name`. |
| `STOPPED_*` during an update | **Do not start the app.** Keep the printed backup and the update record. Ask the publisher for the update recovery procedure. |

To read the last 100 diagnostic messages from the app, run:

```bash
docker compose logs --tail 100 app
```

**What you should see** — Recent startup or request messages prefixed with
the app container name.

## Licence

ScopeΣ is licensed under AGPL-3.0-or-later and provided without warranty.
See `LICENSE`, `LICENSING.md` and `THIRD_PARTY_NOTICES.md` in the bundle and
installation folder for the terms, third-party notices and corresponding source.
