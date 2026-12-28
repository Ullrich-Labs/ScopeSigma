# Run ScopeΣ on a Windows PC

The release bundle is **linux-amd64 only**. Windows uses Docker Desktop with
Linux containers and the source `scripts/deploy.ps1` path with published
local-only example passwords. Use it for local use and testing only.
It is **NOT VERIFIED** until the owner's Windows test passes (#223).
The messages below are expected results for that test.

> [!WARNING]
> ScopeΣ has no login. Keep this Windows copy accessible only from your PC
> and keep it off shared networks and the public internet. Plain HTTP is
> unencrypted. Hidden projects are still accessible to people who can reach
> the app. Keep protected backups on another device. [Security model](../11_OPERATIONS_BACKUP_AND_SECURITY.md#security-model-and-self-hosting)

## Set up

Docker Desktop runs the app and database in Linux containers, which are
isolated running environments. Docker Compose starts and stops them together.
PowerShell is the Windows terminal where you type commands. Open it from the
Start menu. Paste each block and press Enter.

1. Install and open Docker Desktop using the [Docker Desktop for Windows instructions](https://docs.docker.com/desktop/setup/install/windows-install/).
   Follow its restart or WSL 2 prompts if shown. WSL 2 lets Windows run the
   Linux environment that Docker Desktop uses.

   **What you should see** — Docker Desktop opens and reports that the engine is running.

2. Check that Docker is running Linux containers.

   ```powershell
   docker info --format '{{.OSType}}'
   ```

   **What you should see** — `linux`. If you see `windows`, use Docker
   Desktop's taskbar menu to switch to Linux containers and try again.

3. Get the ScopeΣ source, meaning the files Windows uses to build the app.
   On the [latest release page](https://github.com/Ullrich-Labs/ScopeSigma/releases/latest),
   under **Assets**, select **Source code (zip)** and use **Extract All** in
   File Explorer. If the page says not found, you have no access yet. Ask
   the maintainer for an invitation. A clone, which is a local copy managed
   by Git, is also suitable. With Git for Windows installed, run this optional command in a
   folder where you want the new `ScopeSigma` folder:

   ```powershell
   git clone https://github.com/Ullrich-Labs/ScopeSigma.git ScopeSigma
   ```

   **What you should see** — A source folder containing `compose.yaml` and
   a `scripts` folder with `deploy.ps1`. With Git the first message is
   `Cloning into 'ScopeSigma'...`.

   Use the folder as extracted. Keep its files as they are without opening
   and re-saving them.

4. Open PowerShell in the folder that contains `compose.yaml`. In File
   Explorer open that folder, type `powershell` into the address bar and
   press Enter.

   **What you should see** — A PowerShell prompt with the source folder path.

5. Allow trusted scripts in this PowerShell window only. The execution policy
   controls which scripts PowerShell will run. If your organisation enforces
   its own policy, ask your administrator for help.

   ```powershell
   Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force
   ```

   **What you should see** — The prompt returns. Closing the window ends the
   temporary setting.

6. Run the local deployment script. It builds the app and starts it. Keep
   Docker Desktop open while it runs. It takes several minutes, longer the
   first time. You will see `Preparing backup directory.`, `Building production runtime image.`,
   `Starting PostgreSQL.`, `Running migrations.`, `Starting local application.`
   and `Waiting up to 180 seconds for application health.`

   ```powershell
   .\scripts\deploy.ps1
   ```

   **What you should see** — `Application is healthy.` followed by
   `Open http://127.0.0.1:3001`. You need the healthy message before continuing.

7. Open `http://127.0.0.1:3001` in your browser on this PC.

   **What you should see** — The ScopeΣ page opens. Choose a profile name
   before editing. The name labels your changes.

## Configuration

Change settings in the same PowerShell window before running the script. The
example uses a different port, which is the number after the colon in the
address. The address `127.0.0.1` means this PC only.

| Setting | What it does | Recommended value |
|---|---|---|
| `PILOT_PORT` | Sets the number in the browser address. | Keep `3001` if free. If busy, choose a free port, such as `3002`. |
| `COMPOSE_PROJECT_NAME` | Names the containers and their Docker volume, which holds the saved database even after containers stop. | Keep `scopesigma-local`. Choose a separate name before the first run only if you want an independent copy. Use the same name again to keep seeing your data. |
| `POSTGRES_PASSWORD`, `APP_DB_PASSWORD`, `PURGE_DB_PASSWORD` | Internal database passwords. | Keep the published local-only examples `scopesigma_local_only`, `scopesigma_app_local_only` and `scopesigma_purge_local_only`. Never use them on a shared network. |

1. If you need a different port, set it in PowerShell.

   ```powershell
   $env:PILOT_PORT = '3002'
   ```

   **What you should see** — The prompt returns without output. Use the same
   setting again when opening another PowerShell window.

2. Run the script again to apply it.

   ```powershell
   .\scripts\deploy.ps1
   ```

   **What you should see** — `Application is healthy.` and
   `Open http://127.0.0.1:3002` for the example port. Your existing data remains.

To select a different project for a separate installation, set
`$env:COMPOSE_PROJECT_NAME = 'scopesigma-test'` before its first run. Set it
again each time you manage that installation in a new PowerShell window.

## Start and stop

1. From the source folder, stop the app and database.

   ```powershell
   .\scripts\deploy.ps1 -Down
   ```

   **What you should see** — `Stopping local stack; keeping database volume.`
   The browser address stops responding.

2. From the source folder, start again when needed. It takes several minutes,
   longer the first time. You will see `Preparing backup directory.`, `Building production runtime image.`,
   `Starting PostgreSQL.`, `Running migrations.`, `Starting local application.`
   and `Waiting up to 180 seconds for application health.`

   ```powershell
   .\scripts\deploy.ps1
   ```

   **What you should see** — `Application is healthy.` and the printed
   address. Your data is still there.

## Update

> [!IMPORTANT]
> Install v0.5.0 separately from v0.4.x. v0.5.0 uses PostgreSQL 19 and a fresh
> `<project>_scopesigma_postgres19_data` volume. Keep the v0.4.x folder,
> PostgreSQL 18 volume and backups. The two database versions use incompatible
> backups. [v0.5.0 release notes](../releases/v0.5.0.md)

### Move projects from v0.4.x to a separate v0.5.0 copy

1. Back up v0.4.x and verify the backup there. Open each project on **Scope**
   and choose **Export → Project file (.json)**. Confirm each file downloads.
   A configured-calculator estimate blocks export of the project. Keep the old
   installation for any affected projects.
2. In a new folder containing the v0.5.0 source, run the setup steps above with
   a distinct `COMPOSE_PROJECT_NAME` and a different free `PILOT_PORT`. Open
   the printed local address. Expect a fresh project list.
3. On **No projects yet**, choose **Import project**. If you already have a
   project open, click **Viewing** to enter **Editing**, then choose
   **Import project…** in the project switcher. Enter and save your name if
   asked.
4. Select the export and choose **Preview import**. If the project code already
   exists, enter a unique code and choose **Validate changes**. Resolve any
   remaining errors, acknowledge each warning and enter an **Internal reason**
   if the field is empty. Choose **Import project** and check the active scope
   and totals.
5. Keep v0.4.x for history, Change Sets, baselines, retired scope and hidden
   status. The project file moves the active scope, phases, controlled
   choices, estimates, allocations, resources and recorded actual effort.

### Update within the same PostgreSQL major version

Use these steps for a later release only if its release notes support updating
from your current release with the same PostgreSQL major version.

1. Back up using the steps below.

   **What you should see** — A checked backup on another device.

2. Get the new release into a **new folder**. Download **Source code (zip)**
   from the [latest release page](https://github.com/Ullrich-Labs/ScopeSigma/releases/latest)
   and extract it into a new folder with File Explorer. Or, with Git for
   Windows, run this command in your PowerShell window, which is still in the
   old source folder. It creates `ScopeSigma-next` next to the old folder and
   leaves the window where it is. Choose a different name if `ScopeSigma-next`
   already exists.

   ```powershell
   git clone https://github.com/Ullrich-Labs/ScopeSigma.git ..\ScopeSigma-next
   ```

   **What you should see** — The new folder contains `compose.yaml` and
   `scripts\deploy.ps1`. The old folder and its backup files are still there.

3. Stop the old copy from the old source folder. Use the same PowerShell
   window and settings as before. If you opened a new window, repeat the
   temporary execution policy step under **Set up** and set any custom
   `COMPOSE_PROJECT_NAME` and `PILOT_PORT` again before you stop the copy.

   ```powershell
   .\scripts\deploy.ps1 -Down
   ```

   **What you should see** — `Stopping local stack; keeping database volume.`

4. Open the new source folder in the same PowerShell window. Replace the
   example path with the new folder that contains `compose.yaml`.

   ```powershell
   Set-Location -LiteralPath 'C:\path\to\ScopeSigma-next'
   ```

   **What you should see** — The PowerShell prompt shows the new folder path.

5. Start the new copy. Keep the same `COMPOSE_PROJECT_NAME` and `PILOT_PORT`
   as before. If you used the defaults, leave those settings alone.

   ```powershell
   .\scripts\deploy.ps1
   ```

   **What you should see** — `Application is healthy.` and your usual
   address.

6. Open the printed address.

   **What you should see** — Your existing projects are present.

## Backup and restore check

1. In ScopeΣ, use the gear button (**Settings**) in the top bar → **Download backup**.

   **What you should see** — A dialog that says the backup includes all projects.

2. Choose **Create and download backup**.

   **What you should see** — Your browser saves a file starting with
   `ScopeSigma-` and ending with `.tar.gz`.

3. Copy the downloaded archive to protected storage on another device.

   **What you should see** — The archive is present on the other device.

4. In PowerShell from the source folder, find the most recently saved ScopeΣ
   archive in Downloads. If your browser saves elsewhere, use that folder in
   place of `"$HOME\Downloads"`.

   ```powershell
   $archive = Get-ChildItem -LiteralPath "$HOME\Downloads" -Filter 'ScopeSigma-*.tar.gz' -File |
     Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName
   $archive
   ```

   **What you should see** — The path to the archive you just downloaded.
   Check the filename before continuing.

5. Compare the archive's SHA-256 fingerprint with its copy on the other
   device. When prompted, enter the copied file's full path without quotation
   marks. If the other device has its own PowerShell, you can run
   `Get-FileHash -LiteralPath 'path to the copied archive'` there instead.

   ```powershell
   Get-FileHash -LiteralPath $archive
   Get-FileHash -LiteralPath (Read-Host 'Path to the copy on the other device')
   ```

   **What you should see** — The two `Hash` values match. If they differ, copy
   the archive again and repeat the check.

6. List the files inside the downloaded archive.

   ```powershell
   tar -tzf "$archive"
   ```

   **What you should see** — Exactly two simple filenames, one ending
   in `.dump` and its matching `.dump.json`. Continue only with a trusted
   archive you downloaded from this app and a listing that matches.

7. Create a new folder for the restore check.

   ```powershell
   $checkName = "check-$(Get-Date -Format yyyyMMddHHmmss)"
   $checkDir = "reports\private\backups\$checkName"
   New-Item -ItemType Directory -Path $checkDir
   ```

   **What you should see** — A new folder starting with `check-`. If the
   command reports that the folder already exists, wait a second and retry
   this step before continuing.

8. Unpack the archive into that folder.

   ```powershell
   tar -xzkf "$archive" -C "$checkDir"
   ```

   **What you should see** — The prompt returns without an error. The
   original archive and your other backups remain in place.

9. Get the dump's filename from the new folder.

   ```powershell
   $dump = (Get-ChildItem -LiteralPath $checkDir -Filter '*.dump' -File).Name
   $dump
   ```

   **What you should see** — One filename ending in `.dump`.

10. Set a name for the separate test database.

    ```powershell
    $restoreDb = "scopesigma_restore_$(Get-Date -Format yyyyMMddHHmmss)"
    $restoreDb
    ```

    **What you should see** — A name starting with `scopesigma_restore_`
    followed by the current date and time.

11. Run the restore check while the local database is running. Allow free
    space for a second copy of the database. The password flag is for this
    local copy with example passwords only.

    ```powershell
    docker compose -f compose.yaml -f compose.pilot.yaml -f compose.local.yaml --profile tools run --rm --no-deps --build -e SCOPESIGMA_ALLOW_LOCAL_DEFAULT_PASSWORDS=true operations pnpm db:restore -- "/backups/$checkName/$dump" --database "$restoreDb"
    ```

    **What you should see** — `"status": "PASS"` and a `receiptPath`. The app
    still uses its original database. If the check fails, keep the files and
    seek help before relying on the archive. [Recovery reference](../operations/RECOVERY_RUNBOOK.md#prepare-a-downloaded-archive-for-verification-or-restore)

12. After `PASS`, remove the test database from the same PowerShell window.
    Keep the same settings as when you ran the check.

    ```powershell
    docker compose -f compose.yaml -f compose.pilot.yaml -f compose.local.yaml --profile pilot exec -T postgres psql -X -U scopesigma -d postgres -c "drop database $restoreDb"
    ```

    **What you should see** — `DROP DATABASE`.

13. Remove the temporary copies of the dump and its description.

    ```powershell
    Remove-Item -LiteralPath "$checkDir\$dump", "$checkDir\$dump.json"
    ```

    **What you should see** — The prompt returns without an error. The
    receipt stays in the check folder. Your downloaded archive and its
    off-device copy stay where you put them.

## Uninstall

1. Run the stop command above from the source folder.

   **What you should see** — The browser address stops responding. The
   database volume and any backup files remain.

2. Still in the source folder, ask Docker Compose which project name this
   copy uses. It is the same name `deploy.ps1` uses.

   ```powershell
   $project = (docker compose -f compose.yaml -f compose.pilot.yaml -f compose.local.yaml config --format json | Out-String | ConvertFrom-Json).name
   "Project: $project"
   ```

   **What you should see** — `Project: scopesigma-local` with the default
   settings, or the custom `COMPOSE_PROJECT_NAME` you set. If the name is not
   the one you used for this copy, set `$env:COMPOSE_PROJECT_NAME` again (see
   **Configuration**) and repeat this step.

3. List the database volume that belongs to exactly this project.

   ```powershell
   docker volume ls --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.volume=scopesigma_postgres19_data"
   ```

   **What you should see** — Exactly one volume named
   `<project>_scopesigma_postgres19_data`, for example
   `scopesigma-local_scopesigma_postgres19_data`. If you see none or more than
   one, stop here.

4. **Optional and permanent.** After verifying and copying your backups,
   delete that one volume only if you intend to erase this copy's data. Run
   this in the same PowerShell window, right after step 3.

   ```powershell
   docker volume rm "${project}_scopesigma_postgres19_data"
   ```

   **What you should see** — Docker prints the name of the volume it removed.
   You can now delete the source folder in File Explorer if you no longer
   need it. Keep a verified backup separately.

Docker keeps the ScopeΣ images (several GB). Removing them is optional.

## If something goes wrong

| What you see | What to do |
|---|---|
| Port already in use | Set a free `PILOT_PORT` and run the script again. |
| Docker unavailable or permission denied | Open Docker Desktop and wait for the engine. If it still fails, ask your PC administrator to check your Docker Desktop access. |
| Wrong hostname or `403 HOST_REJECTED` | Open the printed `127.0.0.1` address on this PC. |
| The destination folder already exists | For a fresh zip or clone, choose a new folder. To start a saved copy, use its existing source folder and project name. |
| Disk space error | Free space on the PC and check Docker Desktop's disk allocation. Preserve the database volume and backups. |
| Health timeout | Keep your data. Collect the app messages with the command below and ask for help. |
| My projects are missing after a restart | Set the earlier `COMPOSE_PROJECT_NAME` in PowerShell and run the script again. Your data is still in the volume for that project name. |
| The address stopped working after a restart | Set the earlier `PILOT_PORT` and run the script again, or open the default address at port `3001`. |

To read the last 100 app messages, run this from the source folder:

```powershell
docker compose -f compose.yaml -f compose.pilot.yaml -f compose.local.yaml --profile pilot logs --tail 100 pilot
```

**What you should see** — Recent messages from the local app. Keep private data
out of any log excerpt you share.

## Owner test checklist (#223)

- [ ] Start with a fresh clone or a source zip extracted into a new folder.
- [ ] Run `.\scripts\deploy.ps1`.
- [ ] See `Application is healthy.`.
- [ ] Open the printed address and check that it responds.
- [ ] Choose a profile and save a change.
- [ ] Run the script again and check that the change is still there.
- [ ] Run `.\scripts\deploy.ps1 -Down`, confirm that the site has stopped, start
  it again and check that the saved change is still there.
- [ ] Download a backup, copy it to another device and compare the fingerprints.
- [ ] Run the restore check, see `PASS` and confirm cleanup leaves the receipt.
- [ ] Update from a new source folder with the same project name and port.
  When the update reuses the database volume, confirm the saved change
  remains. For v0.4.x → v0.5.0, confirm the separate copy starts empty and
  import a project successfully exported from v0.4.x.
- [ ] Uninstall the disposable test copy and confirm only its selected volume is removed.
- [ ] Report the Windows and Docker Desktop versions and any step that required
  knowledge missing from this guide.
