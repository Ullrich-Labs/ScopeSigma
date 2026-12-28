#!/usr/bin/env bash
# Synthetic release-image check. No install, live data, or existing Compose project.
set -euo pipefail
unset COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_PROFILES SCOPESIGMA_PORT SCOPESIGMA_UID SCOPESIGMA_GID SCOPESIGMA_OPERATIONS_IMAGE
# Host operator settings must never override the synthetic loopback instance.
unset SCOPESIGMA_PORT SCOPESIGMA_BIND_ADDRESS SCOPESIGMA_ALLOWED_HOSTS SCOPESIGMA_TRUSTED_PROXIES SCOPESIGMA_ADMIN_PASSWORD_HASH
unset POSTGRES_PASSWORD APP_DB_PASSWORD PURGE_DB_PASSWORD SCOPESIGMA_TIME_ZONE
unset SCOPESIGMA_BUG_REPORT_URL
root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"
exec 9>"$HOME/tmp/scopesigma-gate.lock"
flock 9
project="scopesigma-dev-hardening-smoke-$(date +%s)-$$"
[[ $project == scopesigma-dev-hardening-smoke-* ]] || exit 1
scratch=$(mktemp -d /tmp/scopesigma-hardening-smoke.XXXXXX)
log="$root/reports/private/hardened-release-smoke-$(date -u +%Y%m%dT%H%M%SZ).log"
mkdir -p "$(dirname "$log")"
exec > >(tee "$log") 2>&1
printf 'Source revision: %s\n' "$(git rev-parse HEAD)"
printf 'Source status (git status --porcelain):\n'
status=$(git status --porcelain)
printf '%s\n' "${status:-clean}"
printf 'NOT-A-RELEASE synthetic smoke: %s\nlog: %s\n' "$project" "$log"
cleanup() {
  docker rm -f "$project-migrate-check" "$project-operations-check" 2>/dev/null || true
  docker compose --project-directory "$scratch" -p "$project" down --volumes --remove-orphans || true
  for target in runtime migration operations quality; do docker image rm "$project-$target" || true; done
  rm -rf "$scratch"
}
trap cleanup EXIT
for target in runtime migration operations quality; do
  docker build --target "$target" -t "$project-$target" "$root"
done
port=$(python3 - <<'PORT'
import socket
for port in range(3401,3500):
 s=socket.socket()
 try: s.bind(('127.0.0.1',port)); print(port); break
 except OSError: pass
 finally: s.close()
else: raise SystemExit('No free smoke port')
PORT
)
export SMOKE_PROJECT="$project" SMOKE_SCRATCH="$scratch" SMOKE_PORT="$port"
python3 - <<'CONFIG'
import os,re
import pathlib
Path=pathlib.Path
p=os.environ['SMOKE_PROJECT']; root=Path.cwd(); scratch=Path(os.environ['SMOKE_SCRATCH'])
s=(root/'scripts/release/compose.yaml').read_text()
postgres=re.search(r'^    image: (postgres:\S+)',(root/'compose.yaml').read_text(),re.MULTILINE)[1]
values={'POSTGRES_IMAGE':postgres,'MIGRATION_IMAGE':p+'-migration','RUNTIME_IMAGE':p+'-runtime','OPERATIONS_IMAGE':p+'-operations','REVISION':'NOT-A-RELEASE','COMMITTED_AT':'UNRECORDED','SOURCE_DIRTY':'DIRTY'}
for key,value in values.items(): s=s.replace('@'+key+'@',value)
s=s.replace('  app:\n', '  app:\n    networks:\n      default:\n        aliases: [scopesigma-smoke.test]\n')
s=s.replace('\nvolumes:',f"""
  browser:
    image: {p}-quality
    profiles: [tools]
    environment:
      SMOKE_BASE: http://scopesigma-smoke.test:3000
    command: [node, scripts/dev/hardened-release-browser.mjs]
volumes:""")
(scratch/'compose.yaml').write_text(s)
(scratch/'.env').write_text('POSTGRES_PASSWORD=synthetic_smoke_owner\nAPP_DB_PASSWORD=synthetic_smoke_application\nPURGE_DB_PASSWORD=synthetic_smoke_purge\nSCOPESIGMA_ALLOWED_HOSTS=scopesigma-smoke.test\nSCOPESIGMA_BIND_ADDRESS=127.0.0.1\nSCOPESIGMA_PORT='+os.environ['SMOKE_PORT']+'\n')
CONFIG
compose=(docker compose --project-directory "$scratch" -p "$project")
assert_hardening() {
  docker inspect "$1" | python3 -c '
import json,sys
h=json.load(sys.stdin)[0]["HostConfig"]
assert h["ReadonlyRootfs"] is True, h
assert "ALL" in [x.upper() for x in h["CapDrop"]], h
assert any(x.replace("=", ":") in ("no-new-privileges", "no-new-privileges:true") for x in h["SecurityOpt"]), h
assert not any(x.replace("=", ":") == "no-new-privileges:false" for x in h["SecurityOpt"]), h
assert h["PidsLimit"] and h["PidsLimit"] > 0, h
assert "/tmp" in h["Tmpfs"], h
print("PASS inspected runtime hardening")'
}

# Generate a real synthetic install password hash without using any owner secret.
hash=$(printf '%s\n' 'Synthetic smoke admin password' | "${compose[@]}" run --rm -T operations pnpm admin:password hash | grep '^SCOPESIGMA_ADMIN_PASSWORD_HASH=')
printf '%s\n' "${hash//\$/\$\$}" >> "$scratch/.env"
"${compose[@]}" up -d --wait postgres
"${compose[@]}" run --name "$project-migrate-check" migrate
assert_hardening "$project-migrate-check"
docker rm "$project-migrate-check"
# Match install.sh --demo, using the restricted application role in hardened operations.
"${compose[@]}" run --rm -T operations sh -c 'DATABASE_URL="$APPLICATION_DATABASE_URL" exec pnpm scope:demo --synthetic'
printf 'PASS synthetic demo load through hardened operations\n'
"${compose[@]}" up -d --wait --wait-timeout 150 app
assert_hardening "$("${compose[@]}" ps -q app)"
"${compose[@]}" restart postgres
"${compose[@]}" up -d --wait postgres
"${compose[@]}" run --rm browser
"${compose[@]}" exec -T app node -e 'const fs=require("fs"); if(fs.readdirSync("/backups").some(n=>n.endsWith(".tar.gz")))throw Error("stream archive retained"); fs.writeFileSync("/backups/ScopeSigma-2026-11-13-1200-abcdef12.tar.gz","stale");'
"${compose[@]}" restart app
"${compose[@]}" up -d --wait --wait-timeout 150 app
"${compose[@]}" exec -T app node -e 'if(require("fs").readdirSync("/backups").some(n=>n.endsWith(".tar.gz")))throw Error("stale archive retained");'
"${compose[@]}" run --name "$project-operations-check" operations
assert_hardening "$project-operations-check"
docker rm "$project-operations-check"
# Restore tooling validates hashes, schema, manifests, roles and recovery diagnostics.
"${compose[@]}" run --rm -e DATABASE_ADMIN_URL=postgresql://scopesigma_owner:synthetic_smoke_owner@postgres:5432/postgres operations sh -ec 'dump=$(ls -t /backups/*.dump | head -1); pnpm db:restore -- "$dump" --database scopesigma_restore_hardening_smoke'
printf 'PASS hardened release smoke: migration, synthetic demo, health, CSP browser, admin login, browser backup, cleanup, restart pruning, operations backup, verified disposable restore\n'
