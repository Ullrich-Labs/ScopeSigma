# Entra sign-in go-live

- Post-pilot 2, ticket #602. Use this runbook only after explicit owner approval of the cutover.
  Follow the [sign-in decision](../adr/ADR-099-sign-in-and-project-access.md) and
  the [served deployment procedure](../11_OPERATIONS_BACKUP_AND_SECURITY.md#recorded-deploy-scripts-201).

## Preconditions

- Confirm #599 (sign-in), #600 (project access) and #601 (sharing, Admin and cutover)
  are merged and deployed. Check the deployment record and confirm production is still
  in `unprotected-local`. PR #618 is the #601 dependency. An open PR does not satisfy this check.
- Confirm the approved HTTPS origin, working TLS and the registered callback and logout URLs.
  Have the owner, IT contact, deploy operator and proxy operator available for the window.
- Confirm the [Entra-aware deployment tooling](#deploy-and-rollback) is present on the served
  revision and complete the [isolated rehearsal](#isolated-rehearsal).
  Verify the pre-cutover backup under the recorded deploy procedure before switching modes.

## Owner and IT inputs

- **Owner** chooses where work users reach the app, including the final HTTPS origin
  and who may reach it. Approve any change to the existing network boundary separately.
  Nominate the first Owner and System admin by their work email or sign-in UPN.
- **IT** registers a single-tenant **Web** application. Use the exact approved HTTPS
  origin for `/api/auth/callback/microsoft-entra-id` (redirect URI) and `/signed-out`
  (front-channel logout URL). Grant delegated `openid`, `profile`, `email`,
  `offline_access` and `User.Read`. Use no admin-consent-only permissions and set
  user assignment to **not required**. These settings come from the owner's IT request
  on #599.
- **IT** includes the optional ID-token `email` claim. The app uses the sign-in UPN
  when email is absent. Check that the token carries `acct` for guest classification
  and `sid` for front-channel logout.
  [Entra setup](../11_OPERATIONS_BACKUP_AND_SECURITY.md#entra-setup-for-the-later-602-cutover)
- **IT** sends the Directory (tenant) ID, Application (client) ID, client secret
  **value** and UTC expiry to the deploy operator over the approved secure channel.
  **Operator** records the expiry and rotation date in the private operations record.
  Keep the secret in the private deployment environment. Keep credentials and session
  material out of Git, issue comments and shared evidence.
- **Owner** confirms the guest policy. Keep guest sign-in disabled by default.
  If approved, guests can receive direct grants after signing in. Pending email grants
  do not activate for guests.

## Deploy-host settings

- Create a fresh private evidence directory before writing `env-target` or
  redirecting `run.sh` output into it. The shell opens files before the scripts
  check for reuse and can truncate logs or overwrite `env-target`, which
  cutover recovery reads as the approved input.
- Make a complete copy of the served `.env` at `<evidence>/env-target` as an
  operator-owned regular file with mode 600. Set `SCOPESIGMA_SIGN_IN=entra` and
  stage these settings together, using the inputs above.
  - `SCOPESIGMA_PUBLIC_ORIGIN` is the HTTPS origin with optional port and no path.
  - `SCOPESIGMA_ENTRA_TENANT_ID`, `SCOPESIGMA_ENTRA_CLIENT_ID` and
    `SCOPESIGMA_ENTRA_CLIENT_SECRET` come from IT.
  - `SCOPESIGMA_ENTRA_ALLOW_GUESTS` is unset or `false` to block guests, `true` only
    with owner approval.
  - `SCOPESIGMA_ALLOWED_HOSTS` includes the public host and the loopback health-check host.
    Leave `SCOPESIGMA_ENTRA_AUTHORITY` unset on the deploy host.
- Set `SITE_HOST` in the private site file to the public origin hostname. Both
  the running local configuration and the Entra target must allow that host.
  Back up the private
  sign-in state file and the deployment evidence with the private operations record.
- Preserve the public Host header at the HTTPS proxy and omit callback and logout query
  strings from access logs. `unprotected-local` refuses any non-empty Entra setting,
  including public origin, authority override and guest policy. `entra` refuses missing
  or invalid required settings. Provider failures leave sign-in enforced.

## Cutover

1. Keep work-user access closed during the switch. Allow the operator and designated
   test accounts through the controlled HTTPS path for verification. If the public
   hostname changes, first add it to the live `SCOPESIGMA_ALLOWED_HOSTS` using the
   approved site configuration procedure and complete an ordinary local deploy.
   Verify that the running local app accepts the new host before setting
   `SITE_HOST` to it for the cutover. Keep the loopback health-check host allowed.
   Use the served
   `run.sh` procedure with `--env-target <evidence>/env-target`. If the application
   revision is already deployed, also pass `--config-only` and use that full revision
   for both `--rev` and `--previous`. Run the same command with `--dry-run` first.
2. Have the nominated owner sign in once. With no grants, the workspace says
   **No projects are shared with you yet**. Wait to create or share projects until
   the existing inventory is verified.
3. In the operations environment for the same installation database and deployed
   revision, pass the sign-in and allowed-host variables and `LOCAL_ACTOR_ID` and
   `LOCAL_ACTOR_NAME` by name using `docker compose run -e` for the `operations`
   service. Use the configured operator identity for attribution. Run the dry run first.

   ```sh
   pnpm access:cutover -- --admin-email '<owner email or UPN>'
   ```

   The cutover dry run leaves grants untouched. The address must match exactly
   one account in the configured tenant that has already signed in. Check the matched name, System admin grant plan
   and the counts of projects to assign and skip against the pre-cutover inventory.
   Investigate any unexpected existing Owner grants or skipped projects before applying.
4. Apply for the same account.

   ```sh
   pnpm access:cutover -- --admin-email '<owner email or UPN>' --apply
   ```

   This adds the System admin grant if missing and grants Owner on all ownerless
   projects, including Hidden and Archived projects. Existing Owners and historical
   `LOCAL_UNVERIFIED` attribution stay intact. Apply is idempotent. If it reports
   failed project IDs, keep access restricted, resolve the failure and rerun.
   Require `Projects without an Owner: 0`.
5. Run the probes below, then [reconcile all grants](#initial-grant-reconciliation).
   Record both results before opening access to work users. On failure, keep access
   closed and follow the approved rollback or access-shutdown procedure.

## Post-deploy probes

- **Signed out.** Through the approved HTTPS host, a fresh browser is redirected
  from `/` to `/sign-in`. A cookie-free `GET /api/projects` and `GET /api/about`
  return 401. `GET /api/health` returns 200 with the database available.
- **Signed-in stranger.** Use a separate browser profile and an account with no grants.
  Confirm a private project is absent from the list. With the stranger's valid
  session, send `GET /api/projects/<project-id>/scope` and a read-only baseline
  preflight, `POST /api/projects/<project-id>/baselines/preflight` with the public
  Origin, `Content-Type: application/json` and body `{}`. Repeat both requests
  with a well-formed nonexistent project ID. Each must return the same
  non-disclosing 404 `PROJECT_NOT_FOUND`. Use a private project because signed-in
  users may read templates where available. With the same session, send
  `GET /api/diagnostics/events` and expect 403 `ADMIN_REQUIRED`.
- **Owner.** Reload after apply. Open a project and reconcile the full inventory,
  including Hidden and Archived projects, in **Settings → Admin → Project access**.
  Confirm the nominated account is an Owner on every existing project and that **People**
  shows its System admin grant. The Entra-mode integrity audit should report zero
  violations for `active-project-owners`.
- **Local actor headers.** With the owner's session and the public Origin, send a
  JSON `POST /api/projects/<project-id>/baselines/preflight` with body `{}` and
  `X-ScopeSigma-Actor-Key` or `X-ScopeSigma-Actor-Name`. Expect 400
  `LOCAL_ACTOR_REJECTED`. Baseline preflight leaves project history intact.
- **Front-channel logout.** In a test browser with an active app session, initiate
  Entra sign-out so the provider calls `/signed-out` with the session ID. Confirm the
  callback occurred and the old app session now gets 401 from `/api/projects`.
  A 200 from the landing page alone does not show that the session was revoked.
  Record outcomes without cookies or logout query strings.

## Initial grant reconciliation

- Before opening access, verify [ADR-099 decision 5](../adr/ADR-099-sign-in-and-project-access.md#decision)
  across the entire installation. Cutover preserves existing grants.
- In the operator's `psql` session connected to the cutover database, run the
  read-only queries below. Replace the two placeholders with the configured tenant
  ID and the same normalized email or UPN used for cutover. The grant tables are
  from #600. The `users.upn` lookup requires #601.

  ```sql
  \set tenant_id '<configured tenant ID>'
  \set owner_address '<normalized owner email or UPN>'
  BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;

  SELECT id AS owner_user_id, entra_object_id, email, upn
  FROM public.users
  WHERE identity_source = 'ENTRA' AND entra_tenant_id = :'tenant_id'::uuid
    AND (email = :'owner_address' OR upn = :'owner_address');

  SELECT p.id AS project_id, p.code, p.status, p.hidden,
         g.id AS grant_id, g.role, g.user_id, g.pending_email
  FROM public.projects AS p
  LEFT JOIN public.project_access_grants AS g
    ON g.project_id = p.id AND g.ended_at IS NULL
  ORDER BY p.code, g.id;

  SELECT id AS grant_id, user_id
  FROM public.system_admin_grants
  WHERE ended_at IS NULL
  ORDER BY id;
  COMMIT;
  ```

- The first query must return exactly one row. Use its `owner_user_id` as the
  nominated account's ID for both grant checks.
- For every `project_id` in the second query, including Hidden and Archived
  projects, count all rows with a non-null `grant_id`. The count must be exactly
  one. That row must have `role = OWNER`, `user_id = owner_user_id`, and
  `pending_email IS NULL`. The result must contain zero pending grants.
- The third query must return exactly one active System admin grant, with
  `user_id = owner_user_id`.
- On any mismatch, stop and keep ingress closed. Resolve the mismatch through
  supported access management, rerun all three checks, and record redacted
  results before opening access.

## Isolated rehearsal

On 2026-11-25 at revision `3f827829`, the earlier manual isolated setup,
backup verification and the real-Compose quarantine marker component check passed.
On 2026-11-25 at revision `55207a51` the disposable-site setup and steps 2, 3 and 5
ran on a synthetic site with the mock Entra (#643 harness) and **passed**: config-only
cutover to `enforcing`, grant reconciliation, stranger and signed-out denial, front-channel
logout, first-cutover failure to `shut-down` with maintenance 503s and recovery, later
rollback (enforcing, restored the earlier revision) and missing-image shutdown. This
rehearsal exposed two defects covered by the #646
regression tests. Same-revision backup copies collided, and the deploy script
refused a byte-identical recovery target. The rehearsal moved the first backup
aside and used a settings change. Repeat step 3 with the updated deploy scripts
before cutover. Step 4 (quarantine) was not rerun here. The actual HTTPS callback and
front-channel logout with IT's registration, production Caddy and maintenance
routing, bridge-network trusted-proxy IP, labelled USB copy and live signed-in
probes remain for the approved cutover.

On 2026-12-05 at revision `8433b146` the full isolated rehearsal (steps 1 to 6, synthetic data and fake Entra test
values only) was repeated on disposable sites with the updated deploy scripts and **passed**: setup, cutover and access
checks, shutdown with byte-identical recovery, quarantine, enforcing rollback and missing-image shutdown. No defect was
found (comment on #602). The open items above still hold.

1. **Disposable-site setup (rehearsed 2026-11-25 on the disposable site).** In a clean linked worktree at the reviewed revision, initialize a synthetic
   [isolated project](ISOLATED_DEVELOPMENT_ENVIRONMENT.md). Run the commands
   from the root of that worktree in Bash on Linux. In this example 3400 is the pilot,
   3401 the HTTPS proxy, 3402 PostgreSQL and 3403 the mock provider. Use four
   free ports in 3400–3499. The pilot, Caddy and mock use host networking,
   each bound to loopback. PostgreSQL publishes only to loopback. The mock
   stays up while the pilot is removed or recreated.

   ```sh
   umask 077
   scripts/isolated-dev-env.sh init --port 3400
   scripts/dev/disposable-site.sh init "$PWD" 3401 3402 3403
   private="$PWD/reports/private/disposable-site"
   export SCOPESIGMA_DEPLOY_SITE_FILE="$private/site.env"
   A=$(git rev-parse HEAD)
   mkdir "$private/build-A" "$private/cutover" "$private/setup"
   scripts/ops/deploy/build.sh --rev "$A" --evidence "$private/build-A"
   scripts/dev/disposable-site.sh bootstrap "$PWD" --rev "$A"
   prepare_disposable_compose() {
     DEPLOY_LIB_DIR="$PWD/scripts/ops/deploy"
     source "$DEPLOY_LIB_DIR/lib.sh"
     load_site "$(site_file)"
     enter_served_checkout
     disposable_compose_ready
   }
   (
     set -euo pipefail
     prepare_disposable_compose
     deploy_compose run --rm --no-deps --pull never operations pnpm scope:demo --synthetic
     deploy_compose run --rm --no-deps --pull never operations \
       node node_modules/tsx/dist/cli.mjs scripts/ops/db-backup.ts > "$private/setup/backup.log"
   )
   python3 -I scripts/ops/deploy/checks.py backup-verify "$private/setup"
   curl -k --noproxy '*' https://127.0.0.1:3401/api/health
   ```

   The disposable guard protects against accidental access to production
   resources and writes from inside containers. The rehearsal host operator
   account is trusted. The helper and deploy tools render one mode-600
   snapshot per settings phase outside the bind mounts and evidence tree.
   Each Compose call hashes the bytes it reads and sends those same bytes
   through stdin with `-f -`. The ship lock protects cleanup of abandoned
   snapshots, and evidence export excludes them. Containers cannot mount the
   site or evidence root. Existing backup tools use the dedicated backup
   directory. The mock reads claims through `mock-input/` and writes only
   to its separate `mock-output/` mount.

   Trust the disposable Caddy CA only in the dedicated test browser profile,
   or use a disposable test browser context configured for the internal
   certificate. Record the synthetic project counters, history and backup
   verification. The deploy scripts verify their own backup and copy it to
   the same-host scratch directory. The host-networked pilot listens directly
   on loopback, so removing it closes that port. The pilot sees Caddy as the
   trusted peer `127.0.0.1`.

2. **Config-only cutover (rehearsed 2026-11-25 on the disposable site).** Create the complete
   private target from the disposable `.env` and the generated settings:

   ```sh
   E="$private/cutover"
   grep -v '^SCOPESIGMA_SIGN_IN=' .env > "$E/env-target"
   jq -r 'to_entries[] | select(.key | startswith("SCOPESIGMA_")) |
     "\(.key)=\(.value)"' "$private/mock-output/mock-settings.json" >> "$E/env-target"
   scripts/ops/deploy/run.sh --keep-pg none -- --rev "$A" --previous "$A" \
     --config-only --env-target "$E/env-target" --evidence "$E" --dry-run
   scripts/ops/deploy/run.sh --keep-pg none -- --rev "$A" --previous "$A" \
     --config-only --env-target "$E/env-target" --evidence "$E"
   ```

   Sign in the mock owner, then run the [cutover commands](#cutover) through
   the disposable operations service. This passes private values by name.

   ```bash
   (
     set -euo pipefail
     prepare_disposable_compose
     pass=(-e LOCAL_ACTOR_ID -e LOCAL_ACTOR_NAME)
     export LOCAL_ACTOR_ID=rehearsal-operator LOCAL_ACTOR_NAME='Rehearsal Operator'
     while IFS='=' read -r key value; do
       case "$key" in
         SCOPESIGMA_SIGN_IN|SCOPESIGMA_PUBLIC_ORIGIN|SCOPESIGMA_ALLOWED_HOSTS|SCOPESIGMA_ENTRA_*)
           export "$key=$value"
           pass+=(-e "$key")
           ;;
       esac
     done < "$E/env-target"
     cutover() {
       deploy_compose run --rm --no-deps --pull never "${pass[@]}" \
         operations pnpm access:cutover -- --admin-email member@example.test "$@"
     }
     cutover && cutover --apply && cutover --apply
   )
   ```

   Expect zero grants added on repeat, zero ownerless projects and unchanged
   project counters and history.

   After the owner callback completes, write the following to
   `"$private/mock-input/claims.json"` and sign in using a fresh stranger profile.

   ```json
   {
     "oid": "68aa626f-3c83-4b90-bb09-c0c21425ab91",
     "email": "stranger@example.test",
     "preferred_username": "stranger-upn@example.test",
     "sid": "mock-stranger-sid",
     "name": "Synthetic Stranger"
   }
   ```

   Verify the **Synthetic Stranger** profile and its separate Entra user row
   before testing denial. Remove `claims.json` before another owner sign-in.
   Run the [post-deploy probes](#post-deploy-probes) and
   [grant reconciliation](#initial-grant-reconciliation). Send the mock
   owner's `sid` from `mock-settings.json` to `/signed-out` without a cookie
   and verify that the existing owner session loses API access.

3. **First-cutover failure (rehearsed 2026-11-25 on the disposable site).** Run
   `scripts/dev/disposable-site.sh destroy "$PWD"` and repeat step 1 with a fresh
   fixture and latch. Prepare the step 2 target and add this test-only
   post-switch hook to the new evidence directory before applying:

   ```sh
   mkdir -p "$E/hooks/post-switch.d"
   cat > "$E/hooks/post-switch.d/10-fail" <<'SH'
   #!/bin/bash
   while [[ ! -f "$1/fail-now" ]]; do sleep 1; done
   exit 1
   SH
   chmod +x "$E/hooks/post-switch.d/10-fail"
   ```

   While the apply waits at the hook, sign in the owner to obtain an existing
   session. Run `touch "$E/fail-now"` to trigger shutdown. The scripts stop
   and remove the pilot, including stopped containers, verify direct curl
   exit 7 and check that Caddy `/api/health` returns 5xx with `Server: Caddy`,
   without `Via` or JSON. They attempt to read the counters, warning if they
   differ or are unavailable. The scripts record the verified `shut-down`
   state, or leave a quarantine marker if they cannot recover the approved
   environment. Compare the counters and verify the backup independently.
   Caddy still routes to a closed upstream at this point.

   Switch the disposable proxy to maintenance and check the explicit
   maintenance response. These commands also apply in step 5 after shutdown:

   ```sh
   (
     set -euo pipefail
     prepare_disposable_compose
     deploy_compose exec -T caddy caddy reload \
       --address unix//tmp/caddy-admin.sock --config /etc/caddy/Caddyfile.maintenance --adapter caddyfile
   )
   SITE_HOST=127.0.0.1 DEPLOY_PROXY_PORT=3401 \
     python3 -I scripts/ops/deploy/checks.py caddy-maintenance
   ```

   Require Caddy 503 without `Via` or JSON on `/`, `/api/projects`,
   `/api/health` and `/api/backups/download`. Confirm a fresh client and the
   old session receive the maintenance response and cannot reach the upstream
   directly. Keep maintenance in place until an Entra recovery is approved.
   Use the failed cutover evidence directory `"$private/cutover"` for
   same-revision recovery. Confirm the installed Entra settings still deny
   guests (`SCOPESIGMA_ENTRA_ALLOW_GUESTS` is unset or `false`). Keep both
   attempts' backup copies on the same scratch medium. Prepare a
   byte-identical target in fresh private evidence and run preflight.

   ```sh
   (
     set -euo pipefail
     failed_evidence="$private/cutover"
     if ! cmp -s -- .env "$failed_evidence/env-after"; then
       printf 'Installed settings differ from the failed cutover snapshot.\n' >&2
       exit 1
     fi
     E=$(mktemp -d "$private/recovery.XXXXXXXX")
     install -m 600 -- .env "$E/env-target"
     scripts/ops/deploy/run.sh --keep-pg none -- --rev "$A" --previous "$A" \
       --config-only --env-target "$E/env-target" --evidence "$E" --dry-run
     printf 'Recovery evidence directory %s\n' "$E"
   )
   ```

   Reload the normal disposable `/etc/caddy/Caddyfile` before applying so the
   signed-out proxy probes reach the app. Keep access restricted to the isolated
   loopback clients. Set `E` to the printed recovery evidence directory and
   run the same deploy command without `--dry-run`. Require `enforcing` and
   check that each attempt's `usb-copy.log` shows `COPY PASS`
   with a distinct archive path. Verify both copies against their retained
   `SHA256SUMS` and repeat signed-in verification. For the guest probe, put
   `{"acct":1}` in `"$private/mock-input/claims.json"` and sign in from a
   fresh browser profile. Require 403 `ENTRA_GUEST_REJECTED` from the callback
   and 401 from `/api/projects` in the same profile. Remove the claims file
   after the probe.

4. **Quarantine marker.** The 2026-11-25 component check passed at
   `3f827829`. Real Compose refused the marker `.env` at parse time for
   configuration and backup commands. The removed isolated app's container
   ID could not be restarted, and direct curl returned exit 7.
   To repeat the end-to-end failure on a fresh disposable fixture, replace
   the step 3 hook body with `kill -KILL "$PPID"`, interrupting the switch
   while the latch is still `cutover-started`. Remove that fixture's approved
   `env-target` and run `scripts/ops/deploy/rollback.sh --previous "$A" --evidence "$E"`.
   Require the quarantine marker and a non-zero exit from
   `docker compose config` with the dotenv parse error. Keep the private
   snapshots. After checking that the pilot has been removed, use the disposable
   teardown helper. It reads the initialized settings while `.env` holds the marker.

5. **Later rollback (rehearsed 2026-11-25 on the disposable site).** On a fresh fixture,
   complete step 2 to establish a verified enforcing A. In the disposable
   worktree make a throwaway commit changing one runtime comment under
   `src/`, with the same release label and no change to `drizzle/`. Keep the
   worktree at B throughout the B deploys:

   ```sh
   B=$(git rev-parse HEAD)
   E="$private/build-B"
   mkdir "$E"
   git diff --name-only "$A" "$B" > "$E/range-paths.txt"
   scripts/ops/deploy/build.sh --rev "$B" --evidence "$E"
   mkdir -p "$E/hooks/post-switch.d"
   printf '#!/bin/bash\nexit 1\n' > "$E/hooks/post-switch.d/10-fail"
   chmod +x "$E/hooks/post-switch.d/10-fail"
   scripts/ops/deploy/run.sh --keep-pg none -- --rev "$B" --previous "$A" --evidence "$E"
   ```

   Require `ROLLBACK PASS (enforcing)` to A. Verify the restored runtime
   image IDs, migration state, stranger denial and fresh owner sign-in.
   For the shutdown branch, use fresh evidence and the same inputs without
   the failure hook, then remove the disposable pilot's A rollback tag:

   ```sh
   E="$private/deploy-B"
   mkdir "$E"
   cp "$private/build-B/"{range-paths,candidate-images}.txt "$E/"
   scripts/ops/deploy/run.sh --keep-pg none -- --rev "$B" --previous "$A" --evidence "$E"
   prefix=$(sed -n 's/^SITE_IMAGE_PREFIX=//p' "$SCOPESIGMA_DEPLOY_SITE_FILE")
   test "$prefix" = "$(sed -n 's/^COMPOSE_PROJECT_NAME=//p' .env)" &&
     [[ "$prefix" =~ ^scopesigma-dev-[a-z0-9][a-z0-9_-]*$ ]] &&
     docker image rm "$prefix-pilot:dell-rollback-${A:0:7}"
   scripts/ops/deploy/rollback.sh --previous "$A" --evidence "$E"
   ```

   Require `ACCESS SHUT DOWN`. Repeat step 3's maintenance and client
   checks. Retain the private evidence and tear down each fixture with
   `scripts/dev/disposable-site.sh destroy "$PWD"`. The helper prints the
   paths of the retained private site files and scratch backup copies.
6. Record tested revisions, isolated project, action and expected/actual result for
   each step, including any failures and retries. Store redacted evidence privately.
   A database restore is a separate owner decision and must account for sessions
   revoked after the backup. [Recovery runbook](RECOVERY_RUNBOOK.md)

## Rollback-rule amendment approved (D-193)

[D-193 / ADR-102](../adr/ADR-102-authorization-preserving-rollback.md) amends the immediate rollback
rule in ADR-043 and implements ADR-068 decision 8. The guard latches immediately
before the prepared Entra environment is installed. A failed deploy can restore
the last verified enforcing runtime. A manual or completion-probe rollback after
a passed deploy can restore its recorded enforcing predecessor while the live
runtime still matches the last verified images and environment. Both require
database compatibility and successful rollback probes. Otherwise the scripts
stop and remove the app container and verify access is shut down. Removal
prevents a restart with the container's saved settings. For an interrupted
cutover, the scripts recover the approved Entra settings from the cutover
evidence. If recovery fails, the old environment is kept in a private
`env-quarantined` snapshot (numbered on repeat) and `.env` blocks Compose.
Pause backups and every other Compose command while `.env` is quarantined.
Restoring a database backup or clearing the latch requires a separate owner decision.

## Deploy and rollback

The served scripts validate sign-in settings, record runtime identity, read
migration and project state from PostgreSQL and verify readiness through
`/api/health`. In Entra mode, protected endpoints including `/api/about` must
refuse unauthenticated access. Verify signed-in access manually before opening
ingress. If a manual probe fails after a passed deploy, run `rollback.sh --dry-run`
first, using the same evidence directory and previous revision as the intended
rollback. This dry run leaves the runtime and access state untouched and can
refresh records in the evidence directory. With the sign-in guard active, a wrong
evidence directory or a missing rollback image tag on the actual run shuts the app down. Resolve evidence or
tag errors before proceeding. If the previous runtime is ineligible, keep
ingress closed and recover by deploying forward from the shutdown record. Use a fresh
evidence directory for each apply. Each attempt creates a uniquely named backup
archive and verified copy. Keep both copies and their checksums across retries.
For a same-revision repair, pass `--config-only` and an approved Entra
`--env-target`. A byte-identical copy of the installed Entra environment is
accepted for verified `shut-down` state when the pilot is stopped and the
recorded revision and image IDs match. The target must also match the SHA-256
recorded when access shut down, which preserves the guest policy recorded at
shutdown. Use an approved sign-in settings change for other explicit targets
or for a shutdown record created before the fingerprint was recorded.
For `ACCESS SHUTDOWN INCOMPLETE`, keep the app stopped and ingress
closed until the Entra environment and stopped-runtime evidence are reconciled.
If the environment was quarantined after an interrupted cutover, follow the
recovery procedure below.

#619 covers script
behavior with isolated fixtures. Complete the mock-provider rehearsal above
before cutover. The public release and demo paths remain local-mode workflows.

### Recovering a quarantined environment

Keep ingress closed and the app stopped. Recover `env-before`, `env-target`
and `env-after` into the original cutover evidence directory recorded in the
private sign-in state. If those snapshots are permanently lost, get an owner
decision approving a hand-built Entra environment before proceeding.

1. If reconstruction is needed, rebuild `env-before` from verified pre-cutover
   settings. Use a quarantined copy only if it matches that state. Hand-build
   `env-target` from that file with only the approved Entra settings changed.
   Build `env-after` from `env-target` with the cutover target's recorded
   `SOURCE_REVISION`, its commit timestamp in `SOURCE_COMMITTED_AT` (from
   `git show -s --format=%cI <revision>`) and `SOURCE_DIRTY=false`.
   Keep the three files operator-owned and mode 600.
   If the pre-cutover settings or recorded image IDs cannot be verified, keep
   ingress closed and report the missing evidence to the owner.
2. Leave the marker in `.env` and retry `rollback.sh` with ingress closed.
   Rollback validates the snapshots and installs the approved Entra
   environment. Dry run refuses while the marker is present.
3. Require `ACCESS SHUT DOWN` before deploying forward to an enforcing build.
   Reopen ingress only after the signed-out and signed-in probes pass.

## Owner checklist

- [ ] **Owner** chooses the work HTTPS host, allowed audience, guest policy and first
  Owner/System admin account.
- [ ] **IT** registers both exact HTTPS URLs and delivers the tenant ID, client ID,
  client secret and expiry securely. **Operator** records the expiry and rotation date.
- [ ] **Operator** verifies the D-193 deploy tooling on the served revision and
  records the isolated rehearsal's rollback and shutdown results.
- [ ] **Owner** approves the cutover window. **Operator** confirms all preconditions
  and deploys with Entra settings. **Owner** signs in once. **Operator** dry-runs,
  applies and records the probes and full grant reconciliation.
- [ ] **Owner** shares the first projects with colleagues after verification passes.

## Risks to track

- **Email and UPN** come from the tenant. The email claim does not prove mailbox
  ownership. Confirm the intended account before granting access.
- **Guests** increase the sign-in audience when enabled. Confirm the guest policy
  and review direct grants.
- **Client secret expiry** can prevent new sign-ins. Rotate before the recorded
  expiry and verify a fresh sign-in.
- **Sessions** expire after four hours idle or twelve hours from sign-in. Closing a
  tab or blocking new sign-ins does not prove that an existing session was revoked.
