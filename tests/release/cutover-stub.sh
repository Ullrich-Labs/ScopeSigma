#!/usr/bin/env bash
# Public cutover CLI with a stateful Docker boundary. No Docker daemon required.
set -euo pipefail
root=$(cd -- "$(dirname -- "$0")/../.." && pwd -P)
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
mkdir "$fixture/bin" "$fixture/site"
cp "$root/tests/release/cutover-stub-docker.py" "$fixture/bin/docker"
chmod +x "$fixture/bin/docker"
cat > "$fixture/bin/curl" <<'PY'
#!/usr/bin/env python3
import json,pathlib,sys
s=json.loads((pathlib.Path(__file__).resolve().parent.parent/'docker-state.json').read_text())
if 'Host: wrong-host.invalid' in sys.argv:
 print('{"code":"HOST_REJECTED"}\n403')
else:
 new=any(c['running'] and c['labels'].get('com.docker.compose.service')in ('pilot','app') and c['labels'].get('com.docker.compose.project')=='fixture-scopesigma' for c in s['containers'].values())
 print(json.dumps(dict(status='ok',service='scopesigma' if new else 'scopedelta',database=dict(status='available'))))
PY
chmod +x "$fixture/bin/curl"
host_path=$PATH
export PATH="$fixture/bin:$PATH"
setup() {
  rm -rf "$fixture/site" "$fixture/state" "$fixture/bad-config"; mkdir "$fixture/site" "$fixture/state"
  printf 'SITE_HOST=localhost\nSITE_APP_URL=http://127.0.0.1:45678\nSITE_SHIP_LOCK=%s/ship.lock\n' "$fixture" > "$fixture/site.env"
  python3 - "$fixture" <<'PY'
import json,pathlib,sys
p=pathlib.Path(sys.argv[1]);project='fixture-scopedelta'
labels=lambda service: {'com.docker.compose.project':project,'com.docker.compose.service':service}
s=dict(containers={'old-pg':dict(labels=labels('postgres'),running=True),'old-app':dict(labels=labels('pilot'),running=True)},volumes={project+'_'+key:{'com.docker.compose.project':project,'com.docker.compose.volume':key} for key in ('database','backups')},networks={project+'_default':{'com.docker.compose.project':project}})
(p/'docker-state.json').write_text(json.dumps(s));(p/'calls.jsonl').write_text('')
PY
  cat > "$fixture/site/.env" <<'ENV'
COMPOSE_PROJECT_NAME=fixture-scopedelta
POSTGRES_DB=scopedelta
POSTGRES_USER=scopedelta_owner
POSTGRES_PASSWORD=scopedelta_owner_local_only
APP_DB_PASSWORD=scopedelta_app_local_only
PURGE_DB_PASSWORD=scopedelta_purge_local_only
DATABASE_URL=postgresql://scopedelta_app:scopedelta_app_local_only@postgres:5432/scopedelta
SCOPEDELTA_PORT=45678
SCOPEDELTA_ALLOWED_HOSTS=scopedelta.home.arpa
SCOPEDELTA_ADMIN_PASSWORD_HASH='synthetic-scopedelta-$keep-`literal`'
BACKUP_DIRECTORY=/mnt/scopedelta-usb
ENV
  chmod 600 "$fixture/site/.env"
  cp "$fixture/site/.env" "$fixture/original-env"
  printf 'synthetic target\n' > "$fixture/site/new.yaml"
}
cutover() { bash "$root/scripts/ops/cutover-scopesigma.sh" --layout served --checkout "$fixture/site" --env-file "$fixture/site/.env" --old-project fixture-scopedelta --new-project fixture-scopesigma -f "$fixture/site/new.yaml" --state-dir "$fixture/state" --site-file "$fixture/site.env" "$@"; }
refuses() {
  local expected=$1; shift
  if "$@" > "$fixture/output" 2>&1; then echo "FAIL: accepted $expected"; exit 1; fi
  grep -Fq "$expected" "$fixture/output" || { cat "$fixture/output"; exit 1; }
}
setup
before=$(find "$fixture/site" -type f -exec sha256sum {} \; | sort)
cp "$fixture/docker-state.json" "$fixture/before-state"
cutover --dry-run > "$fixture/output" 2>&1
[[ $before == "$(find "$fixture/site" -type f -exec sha256sum {} \; | sort)" ]]
cmp "$fixture/docker-state.json" "$fixture/before-state"
[[ ! -e $fixture/state/.cutover-v0.4.0.lock && -z $(ls -A "$fixture/state") ]]
printf 'PASS: stub dry-run makes no file/resource changes\n'
refuses 'served --state-dir must be outside the checkout' bash "$root/scripts/ops/cutover-scopesigma.sh" --layout served --checkout "$fixture/site" --env-file "$fixture/site/.env" --old-project fixture-scopedelta --new-project fixture-scopesigma -f "$fixture/site/new.yaml" --state-dir "$fixture/site" --site-file "$fixture/site.env" --dry-run
refuses 'served requires --state-dir' bash "$root/scripts/ops/cutover-scopesigma.sh" --layout served --checkout "$fixture/site" --env-file "$fixture/site/.env" --old-project fixture-scopedelta --new-project fixture-scopesigma -f "$fixture/site/new.yaml" --site-file "$fixture/site.env" --dry-run
printf 'PASS: served layout keeps cutover state outside the checkout\n'
# Served layout requires the site file and its ship lock before any Docker access.
: > "$fixture/calls.jsonl"
refuses 'served requires --site-file with SITE_SHIP_LOCK' bash "$root/scripts/ops/cutover-scopesigma.sh" --layout served --checkout "$fixture/site" --env-file "$fixture/site/.env" --old-project fixture-scopedelta --new-project fixture-scopesigma -f "$fixture/site/new.yaml" --state-dir "$fixture/state" --dry-run
grep -v '^SITE_SHIP_LOCK=' "$fixture/site.env" > "$fixture/site-nolock.env"
refuses 'Missing or invalid SITE_SHIP_LOCK' cutover --site-file "$fixture/site-nolock.env" --dry-run
refuses 'Invalid site file' cutover --site-file "$fixture/missing-site.env" --dry-run
[[ ! -s $fixture/calls.jsonl ]]
printf 'PASS: served layout refuses a missing site file or SITE_SHIP_LOCK before Docker access\n'
# An early target-config validation failure leaves no secret-bearing temporaries.
setup
touch "$fixture/bad-config"
cp "$fixture/docker-state.json" "$fixture/before-state"
refuses 'Target postgres must mount' cutover
[[ -z $(find "$fixture/state" \( -name env-target -o -name target-config.json \) -print) ]]
cmp "$fixture/site/.env" "$fixture/original-env"
cmp "$fixture/docker-state.json" "$fixture/before-state"
printf 'PASS: early config-validation failure removes env-target and target-config.json\n'
setup
cutover > "$fixture/output" 2>&1 || { cat "$fixture/output"; exit 1; }
python3 - "$fixture" <<'PY'
import pathlib,sys
p=pathlib.Path(sys.argv[1]);e=(p/'site/.env').read_text()
assert 'SCOPEDELTA_' not in e
assert 'COMPOSE_PROJECT_NAME=fixture-scopesigma\n' in e
assert 'POSTGRES_DB=scopesigma\n' in e
assert 'POSTGRES_USER=scopesigma_owner\n' in e
assert 'POSTGRES_PASSWORD=scopesigma_owner_local_only\n' in e
assert 'DATABASE_URL=postgresql://scopesigma_app:scopesigma_app_local_only@postgres:5432/scopesigma\n' in e
assert "SCOPESIGMA_ADMIN_PASSWORD_HASH='synthetic-scopedelta-$keep-`literal`'" in e
assert 'SCOPESIGMA_ALLOWED_HOSTS=scopedelta.home.arpa' in e
assert 'BACKUP_DIRECTORY=/mnt/scopedelta-usb' in e
assert (p/'site/.env').stat().st_mode & 0o777 == 0o600
assert (p/'site/.env.pre-v0.4.0').read_bytes()==(p/'original-env').read_bytes()
PY
printf 'PASS: stub env rewrites identifiers/URLs/default passwords, preserves secrets/site values and mode 600\n'
refuses 'Second run' cutover
printf 'PASS: stub done-marker second run refuses\n'
setup
cp "$fixture/site/.env" "$fixture/site/.env.pre-v0.4.0"
refuses 'Second run' cutover
printf 'PASS: stub pre-cutover env second run refuses\n'
setup
printf 'SCOPESIGMA_ADMIN_PASSWORD_HASH=duplicate\n' >> "$fixture/site/.env"
refuses 'Already has SCOPESIGMA_' cutover
printf 'PASS: stub new environment second run refuses\n'
# Legacy port spelling is cutover input only. Equal aliases collapse; conflicts refuse.
for keys in typo equal conflicting target-conflict; do
  setup
  case "$keys" in
    typo) sed -i 's/^SCOPEDELTA_PORT=/SCOPEDDELTA_PORT=/' "$fixture/site/.env" ;;
    equal) printf 'SCOPEDDELTA_PORT=45678\nSCOPESIGMA_PORT=45678\n' >> "$fixture/site/.env" ;;
    conflicting) printf 'SCOPEDDELTA_PORT=45679\n' >> "$fixture/site/.env" ;;
    target-conflict) printf 'SCOPESIGMA_PORT=45679\n' >> "$fixture/site/.env" ;;
  esac
  if [[ $keys == *conflict* ]]; then refuses 'Conflicting port aliases' cutover
  else
    cutover > "$fixture/output" 2>&1 || { cat "$fixture/output"; exit 1; }
    [[ $(grep -c '^SCOPESIGMA_PORT=45678$' "$fixture/site/.env") == 1 ]]
    if grep -Eq '^(SCOPEDDELTA|SCOPEDELTA)_PORT=' "$fixture/site/.env"; then exit 1; fi
  fi
done
printf 'PASS: legacy port aliases map once; conflicting old/new aliases refuse\n'
# Source-layout default is valid cutover input, unlike the bundle install port policy.
# Stub dry-run only: nothing binds or probes this port.
setup
sed -i 's/^SCOPEDELTA_PORT=.*/SCOPEDDELTA_PORT=3000/' "$fixture/site/.env"
cutover --dry-run > "$fixture/output" 2>&1 || { cat "$fixture/output"; exit 1; }
printf 'PASS: source-layout legacy default port survives dry-run mapping\n'
setup
sed -i 's/POSTGRES_DB=scopedelta/POSTGRES_DB=scopedelta;unsafe/' "$fixture/site/.env"
refuses 'Unsafe database identifier' cutover
printf 'PASS: unsafe mapped identifier refuses before Docker mutation\n'
# Restore-era database names (scopedelta_<suffix>) cut over; only the prefix is renamed.
suffixed=scopedelta_restore_linux_20261003_scopedelta7
setup
printf '%s\n' "$suffixed" > "$fixture/pg-db"
sed -i "s|^POSTGRES_DB=.*|POSTGRES_DB=$suffixed|; s|@postgres:5432/scopedelta\$|@postgres:5432/$suffixed|" "$fixture/site/.env"
cp "$fixture/site/.env" "$fixture/original-env"
rm -f "$fixture/role-sql.log" "$fixture/psql-targets.log"
cutover > "$fixture/output" 2>&1 || { cat "$fixture/output"; exit 1; }
python3 - "$fixture" "$suffixed" <<'PYSUFFIX'
import pathlib,sys
p=pathlib.Path(sys.argv[1]);old=sys.argv[2];new='scopesigma'+old[len('scopedelta'):]
assert new=='scopesigma_restore_linux_20261003_scopedelta7'
e=(p/'site/.env').read_text()
assert 'POSTGRES_DB='+new+'\n' in e,e
assert 'DATABASE_URL=postgresql://scopesigma_app:scopesigma_app_local_only@postgres:5432/'+new+'\n' in e,e
sqltext=(p/'role-sql.log').read_text()
assert 'ALTER DATABASE "'+old+'" RENAME TO "'+new+'";' in sqltext,sqltext
targets=(p/'psql-targets.log').read_text().split()
# Old database for the pre-cutover snapshot; renamed database afterwards; never a bare default name.
assert targets[0]==old and set(targets)<={old,new,'postgres'} and targets.count(new)>=3,targets
state=next((p/'state/.cutover-v0.4.0').iterdir())
assert (state/'old-db').read_text()==old+'\n' and (state/'new-db').read_text()==new+'\n'
PYSUFFIX
rm -f "$fixture/pg-db"
printf 'PASS: stub restore-era suffixed database cuts over; new name replaces the prefix only (env, rename SQL, logins, snapshots, state)\n'
# Anything else is refused before any lock, state or Docker mutation.
for bad in otherdb scopesigma scopedelta_ scopedelta-restore scopedelta_Restore 'scopedelta_x;y' xscopedelta_restore "scopedelta_$(printf 'a%.0s' {1..53})"; do
  setup
  printf '%s\n' "$bad" > "$fixture/pg-db"
  cp "$fixture/docker-state.json" "$fixture/before-state"
  refuses 'Not a supported v0.3.0 database/owner' cutover
  cmp "$fixture/docker-state.json" "$fixture/before-state"
  cmp "$fixture/site/.env" "$fixture/original-env"
  [[ -z $(ls -A "$fixture/state") ]]
  rm -f "$fixture/pg-db"
done
printf 'PASS: stub unrelated database names, invalid suffixes and names over 63 bytes refuse before any change\n'
# The target stack must open exactly the renamed copy: an environment that still names another database refuses.
# Dry run and real run refuse alike, before the lock, any state file or any stop (#259).
unchanged_before_stop() {
  cmp "$fixture/docker-state.json" "$fixture/before-state"
  cmp "$fixture/site/.env" "$fixture/original-env"
  [[ -z $(ls -A "$fixture/state") ]] || { ls -A "$fixture/state"; exit 1; }
  # Install layout: the state lives in the installation directory.
  [[ -z $(find "$fixture/site" -maxdepth 1 -name '.cutover-v0.4.0*' -print) && ! -e $fixture/site/.env.pre-v0.4.0 ]]
  python3 - "$fixture/calls.jsonl" <<'PYNOSTOP'
import json,sys
calls=[json.loads(x) for x in open(sys.argv[1]).read().splitlines()]
assert not any(c[:1] in (['stop'],['run'],['load']) or c[:2]==['volume','create'] or (c[:1]==['compose'] and 'up' in c) for c in calls),calls
PYNOSTOP
}
# Names derived from the restore-era fixture above: the plain old default and the renamed copy.
old_default=${suffixed%%_*}
new_suffixed=scopesigma${suffixed#"$old_default"}
setup
printf '%s\n' "$suffixed" > "$fixture/pg-db"
cp "$fixture/docker-state.json" "$fixture/before-state"
refuses "Target POSTGRES_DB does not match the renamed database scopesigma_restore_linux_20261003_scopedelta7" cutover
cmp "$fixture/docker-state.json" "$fixture/before-state"
cmp "$fixture/site/.env" "$fixture/original-env"
unchanged_before_stop
rm -f "$fixture/pg-db"
printf 'PASS: stub environment POSTGRES_DB that does not match the running database refuses before any change\n'
# The same refusal in dry run, with both sources and the install-layout limit named (#259 items 2, 3).
setup
printf '%s\n' "$suffixed" > "$fixture/pg-db"
cp "$fixture/docker-state.json" "$fixture/before-state"
refuses "Target POSTGRES_DB does not match the renamed database $new_suffixed; set POSTGRES_DB in the environment file or the private Compose override" cutover --dry-run
grep -Fq 'the v0.4.0 and v0.4.1 bundles support only the default database name' "$fixture/output"
unchanged_before_stop
rm -f "$fixture/pg-db"
printf 'PASS: stub POSTGRES_DB mismatch refuses in dry run too, naming both sources and the install-layout limit\n'
# Every *DATABASE_URL of the resolved target must open the renamed copy (#259).
for case in stale-pilot-url override-old-suffixed override-old-default override-other-host; do
  for dry in --dry-run ''; do
    setup
    case "$case" in
      stale-pilot-url)
        # The running database has a suffix; PILOT_DATABASE_URL still names the plain old name.
        printf '%s\n' "$suffixed" > "$fixture/pg-db"
        sed -i "s|^POSTGRES_DB=.*|POSTGRES_DB=$suffixed|; s|@postgres:5432/$old_default\$|@postgres:5432/$suffixed|" "$fixture/site/.env"
        printf 'PILOT_DATABASE_URL=postgresql://%s_app:synthetic-url-secret-3b@postgres:5432/%s\n' "$old_default" "$old_default" >> "$fixture/site/.env"
        expected="Target pilot DATABASE_URL (value not displayed) does not name the renamed database $new_suffixed" ;;
      override-old-suffixed)
        printf '%s\n' "$suffixed" > "$fixture/pg-db"
        sed -i "s|^POSTGRES_DB=.*|POSTGRES_DB=$suffixed|; s|@postgres:5432/$old_default\$|@postgres:5432/$suffixed|" "$fixture/site/.env"
        printf 'postgresql://%s_owner:synthetic-url-secret-3b@postgres:5432/%s\n' "$old_default" "$suffixed" > "$fixture/override-url"
        expected="Target migrate DATABASE_URL (value not displayed) names the old database $suffixed" ;;
      override-old-default)
        printf 'postgresql://%s_owner:synthetic-url-secret-3b@postgres:5432/%s\n' "$old_default" "$old_default" > "$fixture/override-url"
        expected="Target migrate DATABASE_URL (value not displayed) names the old database $old_default" ;;
      override-other-host)
        printf 'postgresql://%s_owner:synthetic-url-secret-3b@db.invalid:5432/%s\n' "$old_default" "$old_default" > "$fixture/override-url"
        expected="Target migrate DATABASE_URL (value not displayed) names the old database $old_default" ;;
    esac
    cp "$fixture/site/.env" "$fixture/original-env"
    cp "$fixture/docker-state.json" "$fixture/before-state"
    : > "$fixture/calls.jsonl"
    refuses "$expected" cutover ${dry:+"$dry"}
    if grep -Fq 'synthetic-url-secret-3b' "$fixture/output"; then echo "FAIL: database URL value displayed ($case)"; exit 1; fi
    unchanged_before_stop
    rm -f "$fixture/pg-db" "$fixture/override-url"
  done
done
# A URL that names the renamed copy (or the maintenance database) passes.
setup
printf 'postgresql://scopesigma_owner:synthetic-url-secret-3b@postgres:5432/postgres\n' > "$fixture/override-url"
printf 'PURGE_DATABASE_URL=postgresql://%s_purge:%s_purge_local_only@postgres:5432/%s\n' "$old_default" "$old_default" "$old_default" >> "$fixture/site/.env"
cutover --dry-run > "$fixture/output" 2>&1 || { cat "$fixture/output"; exit 1; }
rm -f "$fixture/override-url"
printf 'PASS: stub stale or old-database *DATABASE_URL values refuse before any lock, state or stop, also in dry run; values never shown\n'
# A held site ship lock must block the cutover before it touches Docker.
setup
exec 7>"$fixture/ship.lock"; flock -n 7
if timeout 1 bash "$root/scripts/ops/cutover-scopesigma.sh" --layout served --checkout "$fixture/site" --env-file "$fixture/site/.env" -f "$fixture/site/new.yaml" --state-dir "$fixture/state" --site-file "$fixture/site.env" --dry-run > "$fixture/output" 2>&1; then
  echo 'FAIL: cutover ignored held ship lock'; exit 1
else [[ $? == 124 ]]; fi
[[ ! -s $fixture/calls.jsonl ]]
flock -u 7; exec 7>&-
cutover --dry-run > "$fixture/output" 2>&1
printf 'PASS: served cutover shares SITE_SHIP_LOCK, including dry-run\n'
setup
python3 - "$fixture/docker-state.json" <<'PY'
import json,pathlib,sys
p=pathlib.Path(sys.argv[1]);s=json.loads(p.read_text());s['volumes']['fixture-scopesigma_database']={};p.write_text(json.dumps(s))
PY
refuses 'Target new volume already exists' cutover
printf 'PASS: stub pre-existing unlabelled target volume refuses\n'
for point in copy env migrate start; do
  setup
  export CUTOVER_FAIL_AFTER=$point
  refuses 'ROLLBACK OK' cutover
  unset CUTOVER_FAIL_AFTER
  cmp "$fixture/site/.env" "$fixture/original-env"
  python3 - "$fixture" <<'PY'
import json,pathlib,sys
p=pathlib.Path(sys.argv[1]);s=json.loads((p/'docker-state.json').read_text());calls=[json.loads(x) for x in (p/'calls.jsonl').read_text().splitlines()]
assert set(s['containers'])=={'old-pg','old-app'} and all(c['running'] for c in s['containers'].values())
assert set(s['volumes'])=={'fixture-scopedelta_database','fixture-scopedelta_backups'}
assert set(s['networks'])=={'fixture-scopedelta_default'}
assert ['start','old-pg'] in calls and ['start','old-app'] in calls
assert not any('down' in c for c in calls)
assert not any(c[:2]==['volume','rm'] and c[-1].startswith('fixture-scopedelta') for c in calls)
assert not (p/'site/.env.pre-v0.4.0').exists()
PY
  printf 'PASS: stub failure after %s rolls back same old containers/env; no down or old-volume removal\n' "$point"
done
# Retained data is compared after migrations and before any app container exists.
setup
touch "$fixture/drift"
refuses 'Project sequences/baseline count changed' cutover
grep -Fq 'ROLLBACK OK' "$fixture/output" || { cat "$fixture/output"; exit 1; }
if grep -Fq '7/7' "$fixture/output"; then echo 'FAIL: app step reached before data comparison'; exit 1; fi
python3 - "$fixture" <<'PYDRIFT'
import json,pathlib,sys
p=pathlib.Path(sys.argv[1]);calls=[json.loads(x) for x in (p/'calls.jsonl').read_text().splitlines()]
ups=[c for c in calls if c[:1]==['compose'] and 'up' in c]
assert [c[-1] for c in ups]==['postgres','migrate'],ups
s=json.loads((p/'docker-state.json').read_text())
assert set(s['containers'])=={'old-pg','old-app'} and all(c['running'] for c in s['containers'].values())
PYDRIFT
cmp "$fixture/site/.env" "$fixture/original-env"
rm -f "$fixture/drift"
printf 'PASS: stub data drift after migrate refuses before the app starts and rolls back\n'
# The quiescent backup is taken after the old app stops and before data-before.json.
setup
cutover > "$fixture/output" 2>&1 || { cat "$fixture/output"; exit 1; }
python3 - "$fixture" <<'PYORDER'
import json,pathlib,sys
p=pathlib.Path(sys.argv[1]);calls=[json.loads(x) for x in (p/'calls.jsonl').read_text().splitlines()]
i=lambda pred: next(n for n,c in enumerate(calls) if pred(c))
stop_app=i(lambda c:c==['stop','old-app']); dump=i(lambda c:'pg_dump' in c)
snap=i(lambda c:c[:3]==['exec','-i','old-pg'] and 'psql' in c); stop_pg=i(lambda c:c==['stop','old-pg'])
assert stop_app<dump<snap<stop_pg,(stop_app,dump,snap,stop_pg)
PYORDER
printf 'PASS: stub verified backup is taken after the old writers stop\n'
# Role passwords leave the host only as SCRAM verifiers, also on a failing statement.
secret='synthetic-plain-secret-7f3a'
for mode in success fail; do
  setup
  sed -i "s/^APP_DB_PASSWORD=.*/APP_DB_PASSWORD=$secret/" "$fixture/site/.env"
  cp "$fixture/site/.env" "$fixture/original-env"
  rm -f "$fixture/role-sql.log"
  if [[ $mode == fail ]]; then
    touch "$fixture/fail-roles"
    refuses 'ROLLBACK OK' cutover
    rm -f "$fixture/fail-roles"
    grep -Fq 'ERROR: synthetic failure' "$fixture/state"/.cutover-v0.4.0/*/roles.log
    cmp "$fixture/site/.env" "$fixture/original-env"
  else
    cutover > "$fixture/output" 2>&1 || { cat "$fixture/output"; exit 1; }
  fi
  [[ $(grep -c "PASSWORD 'SCRAM-SHA-256\$4096:" "$fixture/role-sql.log") == 3 ]] || { cat "$fixture/role-sql.log"; exit 1; }
  for leaked in "$secret" scopesigma_owner_local_only scopesigma_purge_local_only; do
    if grep -rFq -- "$leaked" "$fixture/role-sql.log" "$fixture/state" "$fixture/output"; then echo "FAIL: plain-text password reached SQL or logs ($mode)"; exit 1; fi
  done
done
printf 'PASS: stub role passwords are sent as SCRAM verifiers; no plain text in SQL or logs, also on an induced error\n'
# Role passwords must be printable ASCII: refused in preflight (also dry-run), before any state change, value never shown.
for vector in 'U+200B:APP_DB_PASSWORD:synthetic\u200bzero-width-5b' 'U+0340:PURGE_DB_PASSWORD:synthetic\u0340grave-6c' 'U+00E4:POSTGRES_PASSWORD:synthetic-\u00e4pp-7d' 'TAB:APP_DB_PASSWORD:synthetic\ttab-8e'; do
  IFS=: read -r label key raw <<< "$vector"
  for dry in --dry-run ''; do
    setup
    # Python decodes the escapes so the vector is UTF-8 whatever the shell locale (the quality container uses C).
    python3 - "$fixture/site/.env" "$key" "$raw" "$fixture/secret" <<'PYENV'
import pathlib,re,sys
v=sys.argv[3].encode('ascii').decode('unicode_escape'); assert not v.isascii() or '\t' in v
p=pathlib.Path(sys.argv[1]);p.write_text(re.sub('(?m)^'+sys.argv[2]+'=.*$',lambda m:sys.argv[2]+'='+v,p.read_text(encoding='utf-8')),encoding='utf-8')
pathlib.Path(sys.argv[4]).write_text(v+'\n',encoding='utf-8')
PYENV
    cp "$fixture/site/.env" "$fixture/original-env"
    cp "$fixture/docker-state.json" "$fixture/before-state"
    : > "$fixture/calls.jsonl"
    refuses "Role password $key contains non-ASCII characters; set an ASCII password in .env and in PostgreSQL before the cutover. See docs/operations/SELF_HOSTING_REFERENCE.md#cutover-from-v030" cutover ${dry:+"$dry"}
    cmp "$fixture/site/.env" "$fixture/original-env"
    cmp "$fixture/docker-state.json" "$fixture/before-state"
    [[ -z $(ls -A "$fixture/state") ]]
    python3 - "$fixture/calls.jsonl" <<'PYCALLS'
import json,sys
calls=[json.loads(x) for x in open(sys.argv[1]).read().splitlines()]
assert all(c[:1]==['info'] for c in calls),calls
PYCALLS
    if grep -Fqf "$fixture/secret" "$fixture/output"; then echo "FAIL: non-ASCII password value displayed ($label)"; exit 1; fi
  done
done
printf 'PASS: stub non-ASCII role passwords (U+200B, U+0340, U+00E4, TAB) refused in preflight; no state-changing Docker calls, no secret output\n'
# .env is parsed by physical LF lines; control/line-separator characters (which splitlines() would
# split on) are refused by key name in preflight (also dry-run), before any state change, value never shown.
for vector in 'VT:APP_DB_PASSWORD:synthetic-vt-9a\x0b' 'FF:PURGE_DB_PASSWORD:synthetic-ff-9b\x0c' 'U+0085:POSTGRES_PASSWORD:synthetic-nel-9c\x85' 'U+2028:APP_DB_PASSWORD:synthetic-ls-9d\u2028' 'U+2029:PURGE_DB_PASSWORD:synthetic-ps-9e\u2029' 'CR:POSTGRES_PASSWORD:synthetic\rcr-9f'; do
  IFS=: read -r label key raw <<< "$vector"
  for dry in --dry-run ''; do
    setup
    # Python builds the vector so it survives LC_ALL=C; the secret file holds its printable parts.
    python3 - "$fixture/site/.env" "$key" "$raw" "$fixture/secret" <<'PYENV'
import pathlib,re,sys
v=sys.argv[3].encode('ascii').decode('unicode_escape')
p=pathlib.Path(sys.argv[1]);b=p.read_bytes()
b=re.sub(b'(?m)^'+sys.argv[2].encode()+b'=[^\n]*$',lambda m:(sys.argv[2]+'='+v).encode('utf-8'),b);p.write_bytes(b)
assert len(b.decode('utf-8').splitlines())!=len(b.split(b'\n'))-1  # splitlines() would split here
pathlib.Path(sys.argv[4]).write_text(''.join(x+'\n' for x in re.split('[^ -~]',v) if x),encoding='ascii')
PYENV
    cp "$fixture/site/.env" "$fixture/original-env"
    cp "$fixture/docker-state.json" "$fixture/before-state"
    : > "$fixture/calls.jsonl"
    refuses "Environment key $key contains a control or line-separator character (values not displayed); fix the file before the cutover" cutover ${dry:+"$dry"}
    cmp "$fixture/site/.env" "$fixture/original-env"
    cmp "$fixture/docker-state.json" "$fixture/before-state"
    [[ -z $(ls -A "$fixture/state") && ! -s $fixture/calls.jsonl ]]
    if grep -Fqf "$fixture/secret" "$fixture/output"; then echo "FAIL: password value displayed ($label)"; exit 1; fi
  done
done
printf 'PASS: stub control/line-separator characters in .env (VT, FF, U+0085, U+2028, U+2029, CR) refused in preflight; no Docker calls, no secret output\n'
# The rewrite keeps every unrelated line byte-identical (UTF-8, TAB, spaces, quotes, no final LF).
setup
sed -n "/^  python3 - \"\$@\" <<'PY'\$/,/^PY\$/p" "$root/scripts/ops/cutover-scopesigma.sh" | sed '1d;$d' > "$fixture/data.py"
python3 - "$fixture" <<'PYREWRITE'
import pathlib,subprocess,sys
f=pathlib.Path(sys.argv[1]);env=f/'roundtrip.env'
unrelated=['EXTRA_UTF8=gr\u00fcn-\u20ac-\u200b','EXTRA_TAB=a\tb','EXTRA_SPACES=  x  ','EXTRA_QUOTED="a b $c \\n #x"',"EXTRA_SINGLE='q\"$`'",'# comment \u00e4 KEEP','   ','EXTRA_EMPTY=']
head=(f/'original-env').read_bytes().decode('utf-8').split('\n')[:-1]
for final in ('\n',''):
    env.write_bytes(('\n'.join(head+unrelated)+final).encode('utf-8'))
    out=subprocess.run([sys.executable,str(f/'data.py'),'rewrite',str(env),'fixture-scopesigma'],capture_output=True,check=True).stdout
    assert out.endswith(b'\n') and b'\r' not in out
    lines=out[:-1].split(b'\n')
    for line in unrelated: assert lines.count(line.encode('utf-8'))==1,line
    assert b"SCOPESIGMA_ADMIN_PASSWORD_HASH='synthetic-scopedelta-$keep-`literal`'" in lines
    assert lines.count(b'BACKUP_DIRECTORY=/mnt/scopedelta-usb')==1
PYREWRITE
printf 'PASS: stub env rewrite keeps unrelated lines byte-identical\n'
setup_install() {
  setup
  chmod 700 "$fixture/site"
  mkdir -p "$fixture/bundle"
  cp "$root/scripts/ops/cutover-scopesigma.sh" "$fixture/bundle/"
  for file in compose.yaml manifest.json INSTALL.md LICENSE LICENSING.md THIRD_PARTY_NOTICES.md installation.json; do
    printf 'old %s\n' "$file" > "$fixture/site/$file"
  done
  for file in compose.yaml INSTALL.md LICENSE LICENSING.md THIRD_PARTY_NOTICES.md images.tar install.sh release-common.sh update-support.mjs update.sh; do
    printf 'new %s\n' "$file" > "$fixture/bundle/$file"
  done
  # The real release Compose file, with image references filled in as the bundle build does (#713).
  sed 's/@RUNTIME_IMAGE@/scopesigma-release-runtime:fixture/;s/@POSTGRES_IMAGE@/scopesigma-release-postgres:fixture/;s/@MIGRATION_IMAGE@/scopesigma-release-migration:fixture/;s/@OPERATIONS_IMAGE@/scopesigma-release-operations:fixture/' \
    "$root/scripts/release/compose.yaml" > "$fixture/bundle/compose.yaml"
  python3 - "$fixture/bundle" "${1:-0.4.0}" <<'PYINSTALL'
import json,pathlib,sys,hashlib
p=pathlib.Path(sys.argv[1]);files=sorted(f.name for f in p.iterdir() if f.name!='SHA256SUMS')
version=sys.argv[2]
m=dict(formatVersion=2,migrationCount=1,images={r:dict(name='scopesigma-release-'+r+':fixture') for r in ('runtime','migration','operations','postgres')},version=version,label='v'+version,releaseStatus='NOT A RELEASE',revision='a'*40,files=sorted(set(files+['manifest.json'])))
(p/'manifest.json').write_text(json.dumps(m,indent=2)+'\n')
(p/'SHA256SUMS').write_text(''.join(hashlib.sha256((p/f).read_bytes()).hexdigest()+'  '+f+'\n' for f in m['files']))
PYINSTALL
}
install_cutover() { bash "$fixture/bundle/cutover-scopesigma.sh" --layout install --install-dir "$fixture/site" --old-project fixture-scopedelta --new-project fixture-scopesigma "$@"; }
# The release Compose file reads POSTGRES_DB from .env (#713); the published v0.4.0/v0.4.1
# Compose files pinned the default name and refused this suffix.
setup_install 0.4.1
printf '%s\n' "$suffixed" > "$fixture/pg-db"
sed -i -e "s|^POSTGRES_DB=.*|POSTGRES_DB=$suffixed|" \
  -e "s|^\(DATABASE_URL=.*@postgres:5432/\).*|\1$suffixed|" "$fixture/site/.env"
install_cutover --dry-run > "$fixture/output" 2>&1 || { cat "$fixture/output"; exit 1; }
grep -Fq 'DRY RUN: preflight passed; no changes' "$fixture/output"
rm -f "$fixture/pg-db"
printf 'PASS: release Compose file passes preflight for a suffixed database (v0.4.1 manifest)\n'
# The same bundle still refuses an .env that names another database, before any stop or state.
for dry in --dry-run ''; do
  setup_install 0.4.1
  printf '%s\n' "$suffixed" > "$fixture/pg-db"
  cp "$fixture/site/.env" "$fixture/original-env"
  cp "$fixture/docker-state.json" "$fixture/before-state"
  : > "$fixture/calls.jsonl"
  refuses "Target POSTGRES_DB does not match the renamed database $new_suffixed" install_cutover ${dry:+"$dry"}
  unchanged_before_stop
  [[ $(cat "$fixture/site/compose.yaml") == 'old compose.yaml' && ! -e $fixture/site/compose.yaml.pre-v0.4.0 ]]
  rm -f "$fixture/pg-db"
done
printf 'PASS: release Compose file refuses a POSTGRES_DB mismatch before any stop, also in dry run\n'
printf 'changed\n' > "$fixture/bundle/images.tar"
refuses 'Bundle checksum mismatch: images.tar' install_cutover --dry-run
setup_install 0.5.0
refuses 'Expected a stable v0.4.x bundle version' install_cutover --dry-run
printf 'PASS: install cutover still refuses tampered checksums and later minor versions\n'
setup_install
install_cutover > "$fixture/output" 2>&1 || { cat "$fixture/output"; exit 1; }
python3 - "$fixture" <<'PYINSTALL'
import pathlib,json,sys,hashlib
p=pathlib.Path(sys.argv[1]);r=json.loads((p/'site/installation.json').read_text())
assert r['version']=='0.4.0' and r['projectName']=='fixture-scopesigma'
assert r['composeSha256']==hashlib.sha256((p/'site/compose.yaml').read_bytes()).hexdigest()
assert (p/'site/compose.yaml.pre-v0.4.0').read_text()=='old compose.yaml\n'
assert (p/'site/manifest.json').read_bytes()==(p/'bundle/manifest.json').read_bytes()
PYINSTALL
printf 'PASS: stub install layout loads bundle, keeps old compose and updates complete installation identity\n'
# The updater check stubs its own preflight and may need the real Docker CLI for Node.
PATH="$host_path" bash "$root/tests/release/update-after-cutover.sh" "$fixture/site"
# Exercise the updater check with the kind of site-specific identity a real install uses.
cp -a "$fixture/site" "$fixture/another install"
sed -i -e 's/^COMPOSE_PROJECT_NAME=.*/COMPOSE_PROJECT_NAME=another-project/' \
  -e 's/^SCOPESIGMA_PORT=.*/SCOPESIGMA_PORT=46789/' "$fixture/another install/.env"
python3 - "$fixture/another install/installation.json" <<'PYIDENTITY'
import json,pathlib,sys
path=pathlib.Path(sys.argv[1])
record=json.loads(path.read_text())
record['projectName']='another-project'
path.write_text(json.dumps(record, indent=2)+'\n')
PYIDENTITY
PATH="$host_path" bash "$root/tests/release/update-after-cutover.sh" "$fixture/another install"
[[ ${CUTOVER_UPDATE_PREFLIGHT_ONLY:-0} != 1 ]] || exit 0
# Manual removal is separate and only available with exact confirmation and a healthy new stack.
refuses 'Removal requires done marker' install_cutover remove-old-volumes --confirm wrong
cp "$fixture/docker-state.json" "$fixture/before-state"
install_cutover remove-old-volumes --confirm fixture-scopedelta --dry-run > "$fixture/output" 2>&1
cmp "$fixture/docker-state.json" "$fixture/before-state"
install_cutover remove-old-volumes --confirm fixture-scopedelta > "$fixture/output" 2>&1
python3 - "$fixture/docker-state.json" <<'PYREMOVE'
import json,sys
s=json.load(open(sys.argv[1]));assert not any(k.startswith('fixture-scopedelta') for k in s['volumes']);assert 'old-pg' not in s['containers'];assert s['containers']['fixture-scopesigma-app']['running']
PYREMOVE
printf 'PASS: stub explicit manual old-resource removal checks confirmation/health; dry-run is read-only\n'
setup_install
export CUTOVER_FAIL_AFTER=env
refuses 'ROLLBACK OK' install_cutover
unset CUTOVER_FAIL_AFTER
cmp "$fixture/site/.env" "$fixture/original-env"
for file in compose.yaml manifest.json INSTALL.md LICENSE LICENSING.md THIRD_PARTY_NOTICES.md installation.json; do
  [[ $(cat "$fixture/site/$file") == "old $file" ]]
done
[[ ! -e $fixture/site/compose.yaml.pre-v0.4.0 ]]
printf 'PASS: stub install failure restores old compose, manifest, documentation and installation identity\n'
printf 'PASS: all stub scenarios\n'
