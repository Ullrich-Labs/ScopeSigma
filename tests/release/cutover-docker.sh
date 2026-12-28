#!/usr/bin/env bash
# Opt-in synthetic Docker integration; no application/live images or host paths.
set -euo pipefail
root=$(cd -- "$(dirname -- "$0")/../.." && pwd -P)
fixture=$(mktemp -d)
prefix=cutovertest-$(date +%s)-$$
projects=() extra_volumes=()
cp "$root/scripts/ops/cutover-scopesigma.sh" "$fixture/cutover-scopesigma.sh"
cutover_script=$fixture/cutover-scopesigma.sh
postgres=postgres:18.6-alpine3.23@sha256:f1031bf693d8d60b0a0380c51a3510607c7a93c7c1d18bf7af94a3a8dbeb40b8
node=node:24.22.2-bookworm-slim@sha256:01d566e8d94d8c619591d78652babfccd3c6992a3dffa9ed5ab39e11cf6c70e9
cleanup() {
  local rc=$? project id
  trap - EXIT
  set +e
  for project in "${projects[@]}"; do
    while IFS= read -r id; do [[ -z $id ]] || docker rm -f "$id" >/dev/null; done < <(docker ps -aq --filter "label=com.docker.compose.project=$project")
    while IFS= read -r id; do [[ -z $id ]] || docker network rm "$id" >/dev/null; done < <(docker network ls -q --filter "label=com.docker.compose.project=$project")
    while IFS= read -r id; do [[ -z $id ]] || docker volume rm "$id" >/dev/null; done < <(docker volume ls -q --filter "label=com.docker.compose.project=$project")
  done
  # Temporary PostgreSQL/helper containers carry the test's run labels, not Compose labels.
  if [[ -d $fixture ]]; then
    while IFS= read -r id; do
      run=${id##*/}
      while IFS= read -r cid; do [[ -z $cid ]] || docker rm -f "$cid" >/dev/null; done < <(docker ps -aq --filter "label=io.scopesigma.cutover.run=$run")
    done < <(find "$fixture" -mindepth 3 -maxdepth 3 -type d -path '*/.cutover-v0.4.0/*')
  fi
  for id in "${extra_volumes[@]}"; do docker volume rm "$id" >/dev/null 2>&1 || true; done
  rm -rf -- "$fixture"
  exit "$rc"
}
trap cleanup EXIT
printf 'Cutover source SHA-256: %s\n' "$(sha256sum "$cutover_script" | cut -d ' ' -f 1)"
for image in "$postgres" "$node"; do docker image inspect "$image" >/dev/null || { echo "Preload required image: $image"; exit 1; }; done
setup() {
  local name=$1
  db=${2:-scopedelta}
  dir=$fixture/$name; mkdir -m 700 "$dir" "$dir-state"
  old=$prefix-$name-scopedelta new=$prefix-$name-scopesigma
  projects+=("$old" "$new")
  port=$(python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1]);s.close()')
  cat > "$dir/.env" <<ENV
COMPOSE_PROJECT_NAME=$old
POSTGRES_DB=$db
POSTGRES_USER=scopedelta_owner
POSTGRES_PASSWORD=scopedelta_owner_local_only
APP_DB_USER=scopedelta_app
APP_DB_PASSWORD=scopedelta_app_local_only
PURGE_DB_USER=scopedelta_purge
PURGE_DB_PASSWORD=scopedelta_purge_local_only
SCOPEDELTA_ALLOWED_HOSTS=localhost
SCOPEDELTA_PORT=$port
SCOPEDELTA_ADMIN_PASSWORD_HASH=synthetic-scopedelta-retained-secret
BACKUP_DIRECTORY=/mnt/scopedelta-usb
ENV
  chmod 600 "$dir/.env"
  cat > "$dir/old.yaml" <<YAML
services:
  postgres:
    image: postgres:18.6-alpine3.23@sha256:f1031bf693d8d60b0a0380c51a3510607c7a93c7c1d18bf7af94a3a8dbeb40b8
    environment:
      POSTGRES_DB: $db
      POSTGRES_USER: scopedelta_owner
      POSTGRES_PASSWORD: scopedelta_owner_local_only
    volumes: [database:/var/lib/postgresql]
    healthcheck:
      test: [CMD, pg_isready, -U, scopedelta_owner, -d, $db]
      interval: 1s
      timeout: 2s
      retries: 30
  pilot:
    image: node:24.22.2-bookworm-slim@sha256:01d566e8d94d8c619591d78652babfccd3c6992a3dffa9ed5ab39e11cf6c70e9
    entrypoint: [node, -e]
    command: ['require("http").createServer((q,r)=>{r.setHeader("Content-Type","application/json");r.end(JSON.stringify({status:"ok",service:"scopedelta",database:{status:"available"}}))}).listen(3000,"0.0.0.0")']
    ports: ['127.0.0.1:$port:3000']
volumes:
  database:
  backups:
YAML
  cat > "$dir/new.yaml" <<YAML
services:
  postgres:
    image: postgres:18.6-alpine3.23@sha256:f1031bf693d8d60b0a0380c51a3510607c7a93c7c1d18bf7af94a3a8dbeb40b8
    environment:
      POSTGRES_DB: \${POSTGRES_DB:-scopesigma}
      POSTGRES_USER: scopesigma_owner
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD}
    volumes: [database:/var/lib/postgresql]
    healthcheck:
      test: [CMD-SHELL, 'pg_isready -U scopesigma_owner -d "\$\$POSTGRES_DB"']
      interval: 1s
      timeout: 2s
      retries: 30
  migrate:
    image: postgres:18.6-alpine3.23@sha256:f1031bf693d8d60b0a0380c51a3510607c7a93c7c1d18bf7af94a3a8dbeb40b8
    # Connects through a URL built from POSTGRES_DB, like the real migrate service (#259).
    environment:
      DATABASE_URL: postgresql://scopesigma_owner@postgres:5432/\${POSTGRES_DB:-scopesigma}
      PGPASSWORD: \${POSTGRES_PASSWORD}
    entrypoint: [sh, -c, 'psql -X -w -v ON_ERROR_STOP=1 -Atc "SELECT count(*) FROM projects" "\$\$DATABASE_URL" > /dev/null']
  pilot:
    image: node:24.22.2-bookworm-slim@sha256:01d566e8d94d8c619591d78652babfccd3c6992a3dffa9ed5ab39e11cf6c70e9
    environment:
      DATABASE_URL: postgresql://scopesigma_app@postgres:5432/\${POSTGRES_DB:-scopesigma}
    entrypoint: [node, -e]
    command: ['require("http").createServer((q,r)=>{r.setHeader("Content-Type","application/json");if(q.headers.host!=="localhost"){r.statusCode=403;r.end(JSON.stringify({code:"HOST_REJECTED"}));return}r.end(JSON.stringify({status:"ok",service:"scopesigma",database:{status:"available"}}))}).listen(3000,"0.0.0.0")']
    ports: ['127.0.0.1:$port:3000']
volumes:
  database:
  backups:
YAML
  docker compose -p "$old" -f "$dir/old.yaml" up -d --wait --wait-timeout 60 > /dev/null 2>&1
  pg=$(docker ps -q --filter "label=com.docker.compose.project=$old" --filter label=com.docker.compose.service=postgres)
  docker exec -i "$pg" psql -X -U scopedelta_owner -d "$db" -v ON_ERROR_STOP=1 > /dev/null <<'SQL'
SET password_encryption = 'scram-sha-256';
CREATE ROLE scopedelta_app LOGIN PASSWORD 'scopedelta_app_local_only';
CREATE ROLE scopedelta_purge LOGIN PASSWORD 'scopedelta_purge_local_only';
CREATE TABLE projects(id text PRIMARY KEY, change_sequence bigint NOT NULL);
CREATE TABLE baselines(id text PRIMARY KEY, project_id text NOT NULL REFERENCES projects(id));
INSERT INTO projects VALUES ('synthetic-project-one',17),('synthetic-project-two',42);
INSERT INTO baselines VALUES ('synthetic-baseline-one','synthetic-project-one');
SQL
  # Populate a second volume to prove discovery/copy beyond the database volume.
  docker volume create --label "com.docker.compose.project=$old" --label com.docker.compose.volume=backups "${old}_backups" >/dev/null
  docker run --rm --network none --mount "type=volume,src=${old}_backups,dst=/backups" --entrypoint sh "$postgres" -ec 'printf "synthetic backup\n" > /backups/fixture.txt'
  cp "$dir/.env" "$dir/env-original"
  site_file=$fixture/$name-site.env
  printf 'SITE_HOST=localhost\nSITE_APP_URL=http://127.0.0.1:%s\nSITE_SHIP_LOCK=%s\n' "$port" "$fixture/$name-ship.lock" > "$site_file"
}
cutover() { bash "$cutover_script" --layout served --checkout "$dir" --env-file "$dir/.env" --old-project "$old" --new-project "$new" -f "$dir/new.yaml" --state-dir "$dir-state" --site-file "$site_file" "$@"; }
refuses() {
  local expected=$1; shift
  if "$@" > "$dir/result.log" 2>&1; then echo "FAIL: accepted $expected"; exit 1; fi
  grep -Fq "$expected" "$dir/result.log" || { cat "$dir/result.log"; exit 1; }
}
setup success
# Non-ASCII role passwords are refused in preflight (dry-run and real) before anything is stopped; the value is never shown.
cp "$dir/.env" "$dir/env-ascii"
# Python decodes the U+200B escape so the vector is UTF-8 whatever the shell locale.
python3 - "$dir/.env" PURGE_DB_PASSWORD 'synthetic-purge\u200b-secret-4e' "$dir/nonascii-secret" <<'PYENV'
import pathlib,re,sys
v=sys.argv[3].encode('ascii').decode('unicode_escape'); assert not v.isascii()
p=pathlib.Path(sys.argv[1]);p.write_text(re.sub('(?m)^'+sys.argv[2]+'=.*$',lambda m:sys.argv[2]+'='+v,p.read_text(encoding='utf-8')),encoding='utf-8')
pathlib.Path(sys.argv[4]).write_text(v+'\n',encoding='utf-8')
PYENV
cp "$dir/.env" "$dir/env-original"
running_before=$(docker ps -q --filter "label=com.docker.compose.project=$old" | sort)
for dry in --dry-run ''; do
  refuses 'Role password PURGE_DB_PASSWORD contains non-ASCII characters; set an ASCII password in .env and in PostgreSQL before the cutover. See docs/operations/SELF_HOSTING_REFERENCE.md#cutover-from-v030' cutover ${dry:+"$dry"}
  if grep -Fqf "$dir/nonascii-secret" "$dir/result.log"; then echo 'FAIL: non-ASCII password value displayed'; exit 1; fi
  cmp "$dir/.env" "$dir/env-original"
  [[ $running_before == "$(docker ps -q --filter "label=com.docker.compose.project=$old" | sort)" ]]
  [[ -z $(docker ps -aq --filter "label=com.docker.compose.project=$new") && -z $(docker volume ls -q --filter "label=com.docker.compose.project=$new") ]]
  [[ -z $(ls -A "$dir-state") ]]
done
printf 'PASS: real Docker non-ASCII role password refused in preflight; old stack untouched, no new resources, no secret output\n'
# A trailing U+2028 (which splitlines() would strip) in an unquoted password is refused by key name, value never shown.
python3 - "$dir/env-ascii" "$dir/.env" APP_DB_PASSWORD 'synthetic-app-ls-secret-5f\u2028' <<'PYENV'
import pathlib,re,sys
v=sys.argv[4].encode('ascii').decode('unicode_escape'); assert v.endswith('\u2028')
b=pathlib.Path(sys.argv[1]).read_bytes()
pathlib.Path(sys.argv[2]).write_bytes(re.sub(b'(?m)^'+sys.argv[3].encode()+b'=[^\n]*$',lambda m:(sys.argv[3]+'='+v).encode('utf-8'),b))
PYENV
chmod 600 "$dir/.env"; cp "$dir/.env" "$dir/env-original"
for dry in --dry-run ''; do
  refuses 'Environment key APP_DB_PASSWORD contains a control or line-separator character (values not displayed); fix the file before the cutover' cutover ${dry:+"$dry"}
  if grep -Fq 'synthetic-app-ls-secret-5f' "$dir/result.log"; then echo 'FAIL: password value displayed'; exit 1; fi
  cmp "$dir/.env" "$dir/env-original"
  [[ $running_before == "$(docker ps -q --filter "label=com.docker.compose.project=$old" | sort)" ]]
  [[ -z $(docker ps -aq --filter "label=com.docker.compose.project=$new") && -z $(docker volume ls -q --filter "label=com.docker.compose.project=$new") ]]
  [[ -z $(ls -A "$dir-state") ]]
done
printf 'PASS: real Docker trailing U+2028 in a role password refused in preflight; old stack untouched, no new resources, no secret output\n'
cp "$dir/env-ascii" "$dir/.env"; chmod 600 "$dir/.env"
# Custom punctuation-heavy ASCII passwords (quotes, backslash, $, spaces) must log in over TCP as SCRAM verifiers and never be logged.
# shellcheck disable=SC2016 # Literal $ and braces are the point of this password.
app_secret='synthetic "quoted" back\slash $dollar ${brace} sp ace-9c'
purge_secret="synthetic-purge-it's \\\\ \$HOME \`tick\` ~!%^&*()[]{}|;:,.<>?=+@-4e"
python3 - "$dir/.env" "$app_secret" "$purge_secret" <<'PYENV'
import pathlib,re,sys
p=pathlib.Path(sys.argv[1]);s=p.read_text()
# Single quotes keep the APP value literal for Compose too; the PURGE value is unquoted data for the cutover parser.
s=re.sub('(?m)^APP_DB_PASSWORD=.*$',lambda m:"APP_DB_PASSWORD='"+sys.argv[2]+"'",s)
s=re.sub('(?m)^PURGE_DB_PASSWORD=.*$',lambda m:'PURGE_DB_PASSWORD='+sys.argv[3],s)
p.write_text(s)
PYENV
cp "$dir/.env" "$dir/env-original"
cutover --dry-run > "$dir/result.log" 2>&1 || { cat "$dir/result.log"; exit 1; }
grep -Fq 'DRY RUN: preflight passed' "$dir/result.log"
cmp "$dir/.env" "$dir/env-original"
[[ -z $(docker volume ls -q --filter "label=com.docker.compose.project=$new") ]]
printf 'PASS: real Docker dry-run leaves environment/resources unchanged\n'
cutover > "$dir/result.log" 2>&1 || { cat "$dir/result.log"; exit 1; }
newpg=$(docker ps -q --filter "label=com.docker.compose.project=$new" --filter label=com.docker.compose.service=postgres)
config_hash=$(docker compose --project-directory "$dir" --env-file "$dir/.env" -p "$new" -f "$dir/new.yaml" --profile pilot config --hash postgres | awk '$1=="postgres" {print $2}')
[[ -n $config_hash && $config_hash == "$(docker inspect -f '{{index .Config.Labels "com.docker.compose.config-hash"}}' "$newpg")" ]]
printf 'PASS: post-cutover postgres config hash matches ordinary Compose without cutover overlay\n'
[[ $(docker exec "$newpg" psql -X -U scopesigma_owner -d scopesigma -Atc 'SELECT sum(change_sequence) FROM projects') == 59 ]]
[[ $(docker exec "$newpg" psql -X -U scopesigma_owner -d scopesigma -Atc 'SELECT count(*) FROM baselines') == 1 ]]
[[ -z $(docker ps -q --filter "label=com.docker.compose.project=$old") ]]
docker run --rm --network none --mount "type=volume,src=${new}_backups,dst=/backups,readonly" --entrypoint sh "$postgres" -ec 'test "$(cat /backups/fixture.txt)" = "synthetic backup"'
grep -q '^SCOPESIGMA_ADMIN_PASSWORD_HASH=synthetic-scopedelta-retained-secret$' "$dir/.env"
grep -q '^BACKUP_DIRECTORY=/mnt/scopedelta-usb$' "$dir/.env"
printf 'PASS: real Docker cutover retains projects (2), sequences (17/42), baseline (1), second volume and probes\n'
[[ $(docker exec "$newpg" psql -X -U scopesigma_owner -d scopesigma -Atc "SELECT count(*) FROM pg_authid WHERE rolname IN ('scopesigma_owner','scopesigma_app','scopesigma_purge') AND rolpassword LIKE 'SCRAM-SHA-256\$4096:%'") == 3 ]]
for leaked in "$app_secret" "$purge_secret" scopesigma_owner_local_only; do
  if grep -rFq -- "$leaked" "$dir-state" "$dir/result.log"; then echo 'FAIL: plain-text password in cutover state or log'; exit 1; fi
  if docker logs "$newpg" 2>&1 | grep -Fq -- "$leaked"; then echo 'FAIL: plain-text password in PostgreSQL log'; exit 1; fi
done
grep -Fq 'TCP password login verified: scopesigma_app' "$dir/result.log" && grep -Fq 'TCP password login verified: scopesigma_purge' "$dir/result.log"
printf 'PASS: real Docker punctuation-heavy ASCII passwords log in over TCP via SCRAM verifiers; no plain text in state, output or server log\n'
refuses 'Second run' cutover
printf 'PASS: real Docker second run refuses\n'
for point in copy env migrate start; do
  setup "fail-$point"
  refuses 'ROLLBACK OK' env CUTOVER_FAIL_AFTER="$point" bash "$cutover_script" --layout served --checkout "$dir" --env-file "$dir/.env" --old-project "$old" --new-project "$new" -f "$dir/new.yaml" --state-dir "$dir-state" --site-file "$site_file"
  cmp "$dir/.env" "$dir/env-original"
  [[ $(docker ps -q --filter "label=com.docker.compose.project=$old" | wc -l) == 2 ]]
  [[ -z $(docker ps -aq --filter "label=com.docker.compose.project=$new") ]]
  [[ -z $(docker volume ls -q --filter "label=com.docker.compose.project=$new") ]]
  [[ $(docker exec "$pg" psql -X -U scopedelta_owner -d scopedelta -Atc 'SELECT sum(change_sequence) FROM projects') == 59 ]]
  printf 'PASS: real Docker failure after %s restores exact env, same old containers/data; new resources removed\n' "$point"
done
setup drift
# A migrate step that changes retained data must be caught before the app starts.
sed -i 's|SELECT count(\*) FROM projects|UPDATE projects SET change_sequence = change_sequence + 1|' "$dir/new.yaml"
grep -Fq 'UPDATE projects' "$dir/new.yaml"
refuses 'Project sequences/baseline count changed' cutover
grep -Fq 'ROLLBACK OK' "$dir/result.log" || { cat "$dir/result.log"; exit 1; }
if grep -Fq '7/7' "$dir/result.log"; then echo 'FAIL: app started before the data comparison'; exit 1; fi
cmp "$dir/.env" "$dir/env-original"
[[ $(docker ps -q --filter "label=com.docker.compose.project=$old" | wc -l) == 2 ]]
[[ -z $(docker ps -aq --filter "label=com.docker.compose.project=$new") ]]
[[ -z $(docker volume ls -q --filter "label=com.docker.compose.project=$new") ]]
[[ $(docker exec "$pg" psql -X -U scopedelta_owner -d scopedelta -Atc 'SELECT sum(change_sequence) FROM projects') == 59 ]]
printf 'PASS: real Docker data change during migrate refuses before the app starts; old stack and data restored\n'
# A restore-era database name (scopedelta_restore_<...>) is renamed by prefix only; data, logins and probes survive.
restore_db=scopedelta_restore_test_$$
setup restore "$restore_db"
cutover > "$dir/result.log" 2>&1 || { cat "$dir/result.log"; exit 1; }
restore_new=scopesigma_restore_test_$$
newpg=$(docker ps -q --filter "label=com.docker.compose.project=$new" --filter label=com.docker.compose.service=postgres)
grep -q "^POSTGRES_DB=$restore_new\$" "$dir/.env"
[[ $(docker exec "$newpg" psql -X -U scopesigma_owner -d postgres -Atc "SELECT string_agg(datname, ',' ORDER BY datname) FROM pg_database WHERE datname LIKE 'scope%'") == "$restore_new" ]]
[[ $(docker exec "$newpg" sh -c 'printf %s "$POSTGRES_DB"') == "$restore_new" ]]
[[ $(docker exec "$newpg" psql -X -U scopesigma_owner -d "$restore_new" -Atc 'SELECT sum(change_sequence) FROM projects') == 59 ]]
[[ $(docker exec "$newpg" psql -X -U scopesigma_owner -d "$restore_new" -Atc 'SELECT count(*) FROM baselines') == 1 ]]
for role in scopesigma_app scopesigma_purge; do
  [[ $(docker exec -e "PGPASSWORD=${role}_local_only" "$newpg" psql -X -w -h 127.0.0.1 -U "$role" -d "$restore_new" -Atc 'SELECT 1') == 1 ]]
done
grep -Fq 'TCP password login verified: scopesigma_owner' "$dir/result.log"
[[ $(cat "$dir-state"/.cutover-v0.4.0/*/new-db) == "$restore_new" && -f $dir-state/.cutover-v0.4.0.done ]]
# The app's own DATABASE_URL (built from POSTGRES_DB) opens the renamed database over the project network (#259).
newapp=$(docker ps -q --filter "label=com.docker.compose.project=$new" --filter label=com.docker.compose.service=pilot)
app_url=$(docker inspect "$newapp" | python3 -c 'import json,sys; print(next(e.split("=",1)[1] for e in json.load(sys.stdin)[0]["Config"]["Env"] if e.startswith("DATABASE_URL=")))')
[[ $app_url == "postgresql://scopesigma_app@postgres:5432/$restore_new" ]]
[[ $(docker run --rm --network "${new}_default" -e PGPASSWORD=scopesigma_app_local_only --entrypoint psql "$postgres" -X -w -Atc 'SELECT current_database()' "$app_url") == "$restore_new" ]]
printf 'PASS: real Docker restore-era database %s cuts over as %s; data, TCP logins, app URL, probes and state intact\n' "$restore_db" "$restore_new"
setup collision
# Register this deliberately unlabelled collision without replacing the EXIT trap.
extra_volumes+=("${new}_database")
docker volume create "${new}_database" >/dev/null
refuses 'Target new volume already exists' cutover
printf 'PASS: real Docker target-volume collision refuses\n'
printf 'PASS: 11 real-Docker scenarios; synthetic resources cleaned by EXIT trap\n'
