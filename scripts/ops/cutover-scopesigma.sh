#!/usr/bin/env bash
# One-time v0.3.0 -> v0.4.x. Old containers and volumes are the rollback.
set -euo pipefail
set +x
umask 077
fail() { printf 'CUTOVER REFUSED: %s\n' "$*" >&2; exit 1; }
log() { printf '%s\n' "$*"; }
docker_cmd() { env -i PATH="$PATH" HOME="${HOME:-/tmp}" "${CUTOVER_DOCKER:-docker}" "$@"; }
# All configuration is data. Never source .env, a site file, or the state journal.
data() {
  python3 - "$@" <<'PY'
import sys, re, json, pathlib, urllib.parse, hashlib, datetime, hmac, base64, os
mode,*a=sys.argv[1:]
def check(ok,msg):
    if not ok: raise ValueError(msg)
# Control and line-separator characters other than TAB: C0 (incl. CR, VT, FF, FS/GS/RS), DEL,
# C1 (incl. NEL U+0085), U+2028 and U+2029. str.splitlines() would split on several of them and
# Compose's parser may treat them differently, so a file containing any of them is refused.
BAD_CHARS=re.compile('[\x00-\x08\x0a-\x1f\x7f-\x9f\u2028\u2029]')
def envlines(p):
    # Physical lines only: split on LF, never splitlines(); a final LF ends the last line.
    try: text=pathlib.Path(p).read_bytes().decode('utf-8')
    except UnicodeDecodeError: raise ValueError('Environment file is not valid UTF-8 (values not displayed)') from None
    lines=text.split('\n')
    if lines[-1]=='': lines.pop()
    for n,line in enumerate(lines,1):
        if BAD_CHARS.search(line):
            m=re.match(r'([A-Z][A-Z0-9_]*)=',line)
            raise ValueError('Environment '+('key '+m.group(1) if m else 'line %d'%n)+' contains a control or line-separator character (values not displayed); fix the file before the cutover')
    return lines
def readenv(p,raw=False):
    # Values are literal: one pair of matching surrounding quotes is removed; no escapes, no
    # interpolation, no inline comments. raw=True also returns the text after KEY= unchanged.
    result={}; raws={}; lines=envlines(p)
    for line in lines:
        if not line.strip() or line.lstrip().startswith('#'): continue
        m=re.fullmatch(r'([A-Z][A-Z0-9_]*)=(.*)',line)
        check(m is not None,'Unsupported environment syntax (values not displayed)')
        k,v=m.groups(); check(k not in result,'Duplicate environment key: '+k); raws[k]=v
        if v.startswith(("'",'"')):
            check(len(v)>1 and v[-1]==v[0],'Unterminated environment value')
            v=v[1:-1]
        result[k]=v
    return (result,lines,raws) if raw else (result,lines)
def mapped(v): return v.replace('scopedelta','scopesigma').replace('SCOPEDELTA','SCOPESIGMA').replace('ScopeDelta','ScopeSigma')
# Database names: 'scopedelta' or a restore-era 'scopedelta_<suffix>' map by prefix only, so the
# suffix stays byte-identical; must match new_db="${old_db/#scopedelta/scopesigma}" in the shell.
DB_NAME=re.compile(r'scopedelta(?:_[a-z0-9_]+)?')
def mapdb(v): return 'scopesigma'+v[len('scopedelta'):] if DB_NAME.fullmatch(v) and len(v)<=63 else mapped(v)
def rewrite(p,project):
    env,lines=readenv(p)
    port_keys=('SCOPEDDELTA_PORT','SCOPEDELTA_PORT','SCOPESIGMA_PORT')
    ports=[env[k] for k in port_keys if k in env]
    check(len(set(ports))<=1,'Conflicting port aliases')
    check(not any(k.startswith('SCOPESIGMA_') and k!='SCOPESIGMA_PORT' for k in env),'Already has SCOPESIGMA_ keys')
    check('SCOPESIGMA_PORT' not in env or any(k in env for k in port_keys[:2]),'Already has SCOPESIGMA_ keys')
    check(re.fullmatch(r'[a-z0-9][a-z0-9_-]{0,62}',project),'Unsafe project name')
    seen=set()
    out=[]
    for line in lines:
        if not line.strip() or line.lstrip().startswith('#'):
            out.append(re.sub(r'\bSCOPEDELTA_', 'SCOPESIGMA_',line)); continue
        k,raw=line.split('=',1); v=env[k]; new=k.replace('SCOPEDELTA_','SCOPESIGMA_',1)
        if k in port_keys:
            new='SCOPESIGMA_PORT'
            check(re.fullmatch(r'[0-9]{1,5}',v) and 0<int(v)<=65535,'Invalid probe port')
        if new in seen: continue
        seen.add(new)
        if k=='COMPOSE_PROJECT_NAME': v=project
        elif k in ('POSTGRES_DB','POSTGRES_USER','APP_DB_USER','PURGE_DB_USER'):
            v=mapdb(v) if k=='POSTGRES_DB' else mapped(v); check(re.fullmatch(r'[a-z_][a-z0-9_]{0,62}',v),'Unsafe database identifier')
        elif k in ('POSTGRES_PASSWORD','APP_DB_PASSWORD','PURGE_DB_PASSWORD') and re.fullmatch(r'scopedelta(?:_(?:owner|app|purge))?_local_only',v): v=mapped(v)
        elif k.endswith('DATABASE_URL') or k=='DATABASE_URL':
            u=urllib.parse.urlsplit(v)
            check(u.scheme in ('postgres','postgresql') and u.hostname,'Invalid database URL')
            user=urllib.parse.unquote(u.username or ''); password=urllib.parse.unquote(u.password or '')
            user=mapped(user)
            if re.fullmatch(r'scopedelta(?:_(?:owner|app|purge))?_local_only',password): password=mapped(password)
            auth=urllib.parse.quote(user,safe='')+(':'+urllib.parse.quote(password,safe='') if u.password is not None else '')+'@'
            host=u.netloc.rsplit('@',1)[-1]
            path='/'+mapdb(u.path[1:]) if u.path.startswith('/') else mapped(u.path)
            v=urllib.parse.urlunsplit((u.scheme,auth+host,path,u.query,u.fragment))
        # Preserve original bytes for all unchanged values (secrets, hostnames, paths).
        if k=='COMPOSE_PROJECT_NAME' or k in port_keys or k in ('POSTGRES_DB','POSTGRES_USER','APP_DB_USER','PURGE_DB_USER') or v!=env[k]:
            check(re.fullmatch(r'[A-Za-z0-9_:/@.%?=&+,~-]+',v),'Unsafe mapped environment value')
            out.append(new+'='+v)
        else: out.append(new+'='+raw)
    if 'COMPOSE_PROJECT_NAME' not in env: out.append('COMPOSE_PROJECT_NAME='+project)
    return '\n'.join(out)+'\n'
def ident(v):
    check(re.fullmatch('[a-z_][a-z0-9_]*',v),'Unsafe database identifier'); return '"'+v+'"'
def literal(v): return "'"+v.replace("'","''")+"'"
ROLE_PASSWORD_KEYS=('POSTGRES_PASSWORD','APP_DB_PASSWORD','PURGE_DB_PASSWORD')
def ascii_password(v): return all(0x20<=ord(c)<=0x7e for c in v)
def scram(v):
    # Pre-hashed SCRAM-SHA-256 verifier: the plain-text password never reaches the server or its logs.
    salt=os.urandom(16); rounds=4096; b64=lambda b: base64.b64encode(b).decode()
    # Preflight admits printable ASCII only; PostgreSQL's SASLprep passes it through unchanged,
    # so the password bytes are the SCRAM input as is.
    check(ascii_password(v),'Role password is not printable ASCII')
    salted=hashlib.pbkdf2_hmac('sha256',v.encode('ascii'),salt,rounds)
    client=hmac.new(salted,b'Client Key','sha256').digest(); server=hmac.new(salted,b'Server Key','sha256').digest()
    return 'SCRAM-SHA-256$%d:%s$%s:%s'%(rounds,b64(salt),b64(hashlib.sha256(client).digest()),b64(server))
try:
    if mode=='get': print(readenv(a[0])[0].get(a[1],a[2] if len(a)>2 else ''))
    elif mode=='rewrite': sys.stdout.buffer.write(rewrite(*a).encode('utf-8'))
    elif mode=='bundle':
        root=pathlib.Path(a[0]); m=json.loads((root/'manifest.json').read_text())
        files=sorted(['INSTALL.md','LICENSE','LICENSING.md','THIRD_PARTY_NOTICES.md','compose.yaml','cutover-scopesigma.sh','images.tar','install.sh','manifest.json','release-common.sh','update-support.mjs','update.sh'])
        version=m.get('version')
        check(isinstance(version,str) and re.fullmatch(r'0\.4\.(?:0|[1-9][0-9]*)',version),'Expected a stable v0.4.x bundle version')
        check(m.get('files')==files,'Expected complete v0.4.x bundle file list')
        records=(root/'SHA256SUMS').read_bytes().decode('ascii').split('\n'); records=records[:-1] if records[-1]=='' else records
        check(len(records)==len(files),'Incomplete bundle checksums')
        seen=set()
        for record in records:
            match=re.fullmatch(r'([a-f0-9]{64})  ([A-Za-z0-9._-]+)',record)
            check(match is not None,'Invalid checksum record')
            digest,name=match.groups();check(name in files and name not in seen,'Unexpected or duplicate bundle file');seen.add(name)
            f=root/name;check(f.is_file() and not f.is_symlink(),'Missing regular bundle file: '+name)
            actual=hashlib.sha256()
            with f.open('rb') as stream:
                for chunk in iter(lambda:stream.read(1024*1024),b''):actual.update(chunk)
            check(actual.hexdigest()==digest,'Bundle checksum mismatch: '+name)
    elif mode=='config':
        c=json.load(open(a[0])); project=a[1]; mapping=dict(x.split('\t') for x in pathlib.Path(a[2]).read_text().split('\n') if x)
        services=c['services']; check('postgres' in services,'Missing postgres service')
        for key,v in c.get('volumes',{}).items():
            check(not v.get('external') and v.get('name',project+'_'+key)==project+'_'+key,'Target volumes must be project-owned: '+key)
        dbmount=[v for v in services['postgres'].get('volumes',[]) if v.get('type')=='volume' and v['source'] in mapping]
        check(len(dbmount)==1 and dbmount[0]['source']==a[4] and dbmount[0]['target']==a[5],'Target postgres must mount the copied database volume at the original mount')
        # The target stack must open exactly the renamed copy. Sources: the environment file or a
        # private Compose override (served); the install layout reads only .env.
        newdb,olddb=a[6],a[7]
        limit=' The install layout reads it from .env and needs a bundle whose Compose file reads POSTGRES_DB; the v0.4.0 and v0.4.1 bundles support only the default database name.'
        check(services['postgres'].get('environment',{}).get('POSTGRES_DB')==newdb,'Target POSTGRES_DB does not match the renamed database '+newdb+'; set POSTGRES_DB in the environment file or the private Compose override to the running database name before the cutover.'+limit)
        # Every *DATABASE_URL (migrate, app, purge) must open the renamed copy too; values are never displayed.
        for name,service in sorted(services.items()):
            environment=service.get('environment') or {}
            for key,value in sorted(environment.items()):
                if not key.endswith('DATABASE_URL') or not isinstance(value,str): continue
                label='Target '+name+' '+key+' (value not displayed)'
                check(olddb not in value,label+' names the old database '+olddb+'; point it at '+newdb+' in the environment file or the private Compose override, or remove it so the default applies.'+limit)
                try: u=urllib.parse.urlsplit(value); host=u.hostname
                except ValueError: raise ValueError(label+' is not a valid database URL') from None
                check(host!='postgres' or u.path in ('/'+newdb,'/postgres'),label+' does not name the renamed database '+newdb+'; point it at '+newdb+' in the environment file or the private Compose override, or remove it so the default applies.'+limit)
        check(services['postgres']['image']==a[3] or services['postgres']['image'].startswith(('scopesigma-release-postgres:', 'postgres:')),'Unexpected target postgres image')
        for key,v in c.get('networks',{}).items():
            check(not v.get('external') and v.get('name',project+'_'+key)==project+'_'+key,'Target networks must be project-owned')
        print(services['postgres']['image'])
    elif mode=='rename-sql':
        env=readenv(a[0])[0]; old=a[1]; new=mapped(old); db=a[2]; newdb=a[3]
        check(DB_NAME.fullmatch(db) and len(db)<=63 and newdb==mapdb(db),'Unsupported database rename')
        print("SET password_encryption = 'scram-sha-256';")
        print('ALTER DATABASE '+ident(db)+' RENAME TO '+ident(newdb)+';')
        for r in dict.fromkeys((old,'scopedelta_app','scopedelta_purge')):
            print('ALTER ROLE '+ident(r)+' RENAME TO '+ident(mapped(r))+';')
        defaults={new:('POSTGRES_PASSWORD',mapped(old)+'_local_only'),'scopesigma_app':('APP_DB_PASSWORD','scopesigma_app_local_only'),'scopesigma_purge':('PURGE_DB_PASSWORD','scopesigma_purge_local_only')}
        for r,(key,default) in defaults.items():
            value=env.get(key,default); check(value,'Missing database password: '+key)
            print('ALTER ROLE '+ident(r)+' PASSWORD '+literal(scram(value))+';')
    elif mode=='ascii-passwords':
        # Values are never printed; only the key of the first offending password is named.
        # Checked on the raw text after KEY= (quotes included), before any unquoting.
        raws=readenv(a[0],raw=True)[2]
        for key in ROLE_PASSWORD_KEYS:
            if key in raws and not ascii_password(raws[key]):
                print('CUTOVER REFUSED: Role password '+key+' contains non-ASCII characters; set an ASCII password in .env and in PostgreSQL before the cutover. See docs/operations/SELF_HOSTING_REFERENCE.md#cutover-from-v030',file=sys.stderr); sys.exit(1)
    elif mode=='password':
        env=readenv(a[0])[0]; key=a[1]; print(env.get(key,a[2]))
    elif mode=='record':
        root,bundle=map(pathlib.Path,a); m=json.loads((bundle/'manifest.json').read_text()); sha=lambda f:hashlib.sha256((root/f).read_bytes()).hexdigest()
        now=datetime.datetime.now(datetime.timezone.utc).isoformat(); previous=root/'installation.json'
        try: installed=json.loads(previous.read_text()).get('installedAt')
        except (OSError,ValueError,AttributeError): installed=None
        record=dict(formatVersion=1,version=m['version'],label=m['label'],releaseStatus=m['releaseStatus'],revision=m['revision'],projectName=readenv(root/'.env')[0]['COMPOSE_PROJECT_NAME'],composeSha256=sha('compose.yaml'),manifestSha256=sha('manifest.json'),installedAt=installed or now,updatedAt=now,writtenBy='cutover-scopesigma.sh')
        (root/'installation.json').write_text(json.dumps(record,indent=2)+'\n'); (root/'installation.json').chmod(0o600)
except (ValueError,KeyError,OSError) as e:
    print('CUTOVER DATA ERROR: '+str(e),file=sys.stderr); sys.exit(1)
PY
}
usage() {
  cat <<'HELP'
Usage: cutover-scopesigma.sh [remove-old-volumes] --layout install --install-dir DIR [options]
       cutover-scopesigma.sh [remove-old-volumes] --layout served --checkout DIR --env-file FILE -f FILE [-f FILE ...] [options]
Options: --old-project NAME --new-project NAME --backup-dir DIR --site-file FILE
         --state-dir DIR (install: default the installation directory; served: required,
                          outside the checkout so the served checkout stays clean)
         --volume NAME (repeat; otherwise discover all project volumes)
         --skip-volume KEY (repeat; caches only) --dry-run
Removal additionally requires --confirm EXACT_OLD_PROJECT. Never part of cutover.
CUTOVER_DOCKER overrides the Docker executable. CUTOVER_FAIL_AFTER=copy|env|migrate|start tests rollback.
Requires Bash 4+, Python 3, Docker Compose, curl, flock, sha256sum and local disk for copies.
HELP
}
command=cutover layout='' install_dir=${HOME:-/tmp}/scopedelta state_base='' checkout='' env_file='' old='' new='' backup_dir='' site='' confirm='' dry=false
files=() explicit_volumes=() skip=()
while (( $# )); do
  case "$1" in
    remove-old-volumes) command=remove; shift ;;
    --dry-run) dry=true; shift ;;
    --help|-h) usage; exit 0 ;;
    --layout|--install-dir|--state-dir|--checkout|--env-file|--old-project|--new-project|--backup-dir|--site-file|--confirm|--volume|--skip-volume|-f)
      [[ $# -ge 2 && -n $2 ]] || fail "$1 requires a value"
      case "$1" in
        --layout) layout=$2 ;; --install-dir) install_dir=$2 ;; --state-dir) state_base=$2 ;; --checkout) checkout=$2 ;; --env-file) env_file=$2 ;;
        --old-project) old=$2 ;; --new-project) new=$2 ;; --backup-dir) backup_dir=$2 ;; --site-file) site=$2 ;; --confirm) confirm=$2 ;;
        --volume) explicit_volumes+=("$2") ;; --skip-volume) skip+=("$2") ;; -f) files+=(-f "$2") ;;
      esac; shift 2 ;;
    *) fail "Unknown argument: $1" ;;
  esac
done
for tool in python3 curl flock sha256sum timeout cmp stat realpath; do command -v "$tool" >/dev/null || fail "Missing prerequisite: $tool"; done
bundle=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
if [[ $layout == install ]]; then
  root=$(cd -- "$install_dir" && pwd -P); env_file=$root/.env; files=(-f "$root/compose.yaml"); app=app
  [[ -n $state_base ]] || state_base=$root
elif [[ $layout == served ]]; then
  [[ -n $checkout && -n $env_file && ${#files[@]} -gt 0 ]] || fail 'served requires --checkout, --env-file and -f'
  root=$(cd -- "$checkout" && pwd -P); app=pilot
  [[ -n $state_base ]] || fail 'served requires --state-dir outside the checkout'
  # The served host's site file names the shared ship lock; refuse before any Docker access.
  [[ -n $site ]] || fail 'served requires --site-file with SITE_SHIP_LOCK'
else fail 'Choose --layout install or served'; fi
[[ -d $state_base && ! -L $state_base ]] || fail 'State directory must be an existing directory'
state_base=$(cd -- "$state_base" && pwd -P)
[[ $layout == install || ( $state_base != "$root" && $state_base != "$root"/* ) ]] || fail 'served --state-dir must be outside the checkout'
cd -- "$root"
[[ -f $env_file && ! -L $env_file && $(stat -c %a "$env_file") == 600 ]] || fail 'Environment must be a regular file, mode 600'
env_file=$(realpath -- "$env_file")
# Read-only .env preflight before any lock or Docker access: control/line-separator characters
# anywhere, and role passwords that are not printable ASCII (0x20-0x7E), refuse by key name only.
data ascii-passwords "$env_file"
[[ -n $old ]] || old=$(data get "$env_file" COMPOSE_PROJECT_NAME scopedelta)
[[ -n $new ]] || new=${old//scopedelta/scopesigma}
for project in "$old" "$new"; do [[ $project =~ ^[a-z0-9][a-z0-9_-]{0,62}$ ]] || fail 'Invalid project name'; done
[[ $new != "$old" ]] || fail 'Supply a distinct --new-project'
# No exported Compose/database override can change which resources these commands address.
dc() {
  local bounded=()
  [[ ${2:-} != wait ]] || bounded=(timeout 180)
  ${bounded[@]+"${bounded[@]}"} env -i PATH="$PATH" HOME="${HOME:-/tmp}" "${CUTOVER_DOCKER:-docker}" compose --project-directory "$root" --env-file "$1" -p "$new" "${files[@]}" --profile pilot "${@:2}"
}
marker=$state_base/.cutover-v0.4.0.done
host='' url=''
if [[ -n $site ]]; then
  [[ -f $site && ! -L $site ]] || fail 'Invalid site file'
  host=$(data get "$site" SITE_HOST); url=$(data get "$site" SITE_APP_URL)
  ship_lock=$(data get "$site" SITE_SHIP_LOCK)
  [[ $ship_lock == /* && ! -L $ship_lock ]] || fail 'Missing or invalid SITE_SHIP_LOCK in the site file'
  # Same site-wide flock as build/run/retention, including dry-run preflight.
  exec 8>"$ship_lock"; flock -w 3600 8 || fail 'ship lock not acquired within 3600 s'
  [[ $host =~ ^[A-Za-z0-9.-]+$ && $url =~ ^http://127\.0\.0\.1:[0-9]+$ ]] || fail 'Invalid site Host/URL'
fi
if [[ -z $host ]]; then
  host=$(data get "$env_file" SCOPESIGMA_ALLOWED_HOSTS)
  [[ -n $host ]] || host=$(data get "$env_file" SCOPEDELTA_ALLOWED_HOSTS localhost)
  host=${host%%,*}
fi
if [[ -z $url ]]; then
  port=$(data get "$env_file" SCOPESIGMA_PORT)
  [[ -n $port ]] || port=$(data get "$env_file" SCOPEDELTA_PORT)
  [[ -n $port ]] || port=$(data get "$env_file" SCOPEDDELTA_PORT)
  [[ -n $port ]] || port=$(data get "$env_file" PILOT_PORT 3001)
  [[ $port =~ ^[0-9]+$ && $port -gt 0 && $port -le 65535 ]] || fail 'Invalid probe port'
  url=http://127.0.0.1:$port
fi
probe() {
  local expected=$1 i response
  for ((i=0;i<30;i++)); do
    if response=$(curl -fsS --max-time 5 -H "Host: $host" "$url/api/health" 2>/dev/null) &&
      python3 -c 'import json,sys; b=json.loads(sys.argv[1]);sys.exit(not(b.get("status")=="ok" and b.get("service")==sys.argv[2] and b.get("database",{}).get("status")=="available"))' "$response" "$expected" 2>/dev/null; then return 0; fi
    sleep 1
  done
  return 1
}
docker_cmd info >/dev/null 2>&1 || fail 'Docker is unavailable'
if [[ $command == remove ]]; then
  [[ $confirm == "$old" && -f $marker && ! -L $marker ]] || fail 'Removal requires done marker and --confirm EXACT_OLD_PROJECT'
  state=$(cat "$marker")
  [[ $state == "$state_base"/.cutover-v0.4.0/* && -d $state && ! -L $state ]] || fail 'Invalid done marker'
  [[ $(cat "$state/old-project") == "$old" && $(cat "$state/new-project") == "$new" ]] || fail 'Marker project mismatch'
  probe scopesigma || fail 'New stack is not healthy'
  ids=$(docker_cmd ps -aq --filter "label=com.docker.compose.project=$old")
  running=$(docker_cmd ps -q --filter "label=com.docker.compose.project=$old")
  [[ -z $running ]] || fail 'Old containers are running'
  # Only recorded old resources; additional resources require investigation.
  [[ $(printf '%s\n' "$ids" | sort) == "$(sort "$state/old-containers")" ]] || fail 'Old container inventory changed'
  log "Remove recorded stopped containers, networks and volumes of $old"
  "$dry" && exit 0
  while IFS= read -r id; do [[ -z $id ]] || docker_cmd rm "$id" >/dev/null; done < "$state/old-containers"
  while IFS= read -r id; do [[ -z $id ]] || docker_cmd network rm "$id" >/dev/null; done < "$state/old-networks"
  while IFS=$'\t' read -r volume key; do [[ -z $volume ]] || docker_cmd volume rm "$volume" >/dev/null; done < "$state/old-volumes"
  log 'Old resources removed by explicit confirmation'; exit 0
fi
[[ ! -e $marker && ! -L $marker && ! -e $env_file.pre-v0.4.0 && ! -L $env_file.pre-v0.4.0 ]] || fail 'Second run: pre-cutover file or done marker exists'
data rewrite "$env_file" "$new" >/dev/null
[[ -z $(docker_cmd ps -aq --filter "label=com.docker.compose.project=$new") ]] || fail 'New project already has containers'
[[ -z $(docker_cmd volume ls -q --filter "label=com.docker.compose.project=$new") ]] || fail 'New project already has volumes'
[[ -z $(docker_cmd network ls -q --filter "label=com.docker.compose.project=$new") ]] || fail 'New project already has networks'
old_containers=$(docker_cmd ps -aq --filter "label=com.docker.compose.project=$old")
old_running=$(docker_cmd ps -q --filter "label=com.docker.compose.project=$old")
[[ -n $old_containers && -n $old_running ]] || fail 'Old project not found/not running'
pg=$(docker_cmd ps -q --filter "label=com.docker.compose.project=$old" --filter label=com.docker.compose.service=postgres)
[[ -n $pg && $pg != *$'\n'* ]] || fail 'Exactly one running old postgres is required'
# Inspect through a pipe; no private container environment is written or displayed.
mapfile -t pginfo < <(docker_cmd inspect "$pg" | python3 -c '
import json,sys
c=json.load(sys.stdin)[0];e=dict(x.split("=",1) for x in c["Config"]["Env"] if "=" in x);p=e.get("PGDATA","/var/lib/postgresql/18/docker")
m=[m for m in c["Mounts"] if m["Type"]=="volume" and (p+"/").startswith(m["Destination"].rstrip("/")+"/")]
if len(m)!=1:sys.exit(1)
print("\n".join([e["POSTGRES_DB"],e["POSTGRES_USER"],p,c["Image"],m[0]["Name"],m[0]["Destination"]]))')
[[ ${#pginfo[@]} == 6 ]] || fail 'Cannot discover database identity/PGDATA named volume'
old_db=${pginfo[0]} old_owner=${pginfo[1]} pgdata=${pginfo[2]} image=${pginfo[3]} db_volume=${pginfo[4]} mount=${pginfo[5]}
# 'scopedelta' or a restore-era 'scopedelta_<suffix>' (e.g. scopedelta_restore_linux_<date>_<suffix>):
# a valid unquoted PostgreSQL identifier of at most 63 bytes. Only the prefix is renamed.
[[ $old_db =~ ^scopedelta(_[a-z0-9_]+)?$ && ${#old_db} -le 63 && $old_owner =~ ^scopedelta(_owner)?$ ]] || fail 'Not a supported v0.3.0 database/owner'
new_db=${old_db/#scopedelta/scopesigma}
new_owner=${old_owner//scopedelta/scopesigma}
[[ ${#explicit_volumes[@]} -gt 0 ]] || mapfile -t explicit_volumes < <(docker_cmd volume ls -q --filter "label=com.docker.compose.project=$old")
[[ ${#explicit_volumes[@]} -gt 0 ]] || fail 'No old volumes discovered'
old_volumes=() mapped_keys=() copy_volumes=() copy_keys=() db_key=
for volume in "${explicit_volumes[@]}"; do
  owner=$(docker_cmd volume inspect --format '{{index .Labels "com.docker.compose.project"}}' "$volume")
  [[ $owner == "$old" || ( ( -z $owner || $owner == '<no value>' ) && $volume == "${old}_"* ) ]] || fail 'Explicit volume is not owned by the old project'
  key=$(docker_cmd volume inspect --format '{{index .Labels "com.docker.compose.volume"}}' "$volume")
  [[ -n $key && $key != '<no value>' ]] || key=${volume#"${old}_"}
  [[ $key =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$ ]] || fail 'Invalid old volume key'
  mapped_key=${key//scopedelta/scopesigma}
  [[ " ${mapped_keys[*]+"${mapped_keys[*]}"} " != *" $mapped_key "* ]] || fail 'Duplicate mapped volume key'
  old_volumes+=("$volume"); mapped_keys+=("$mapped_key")
  [[ $volume != "$db_volume" ]] || db_key=$mapped_key
  target=${new}_$mapped_key
  if docker_cmd volume inspect "$target" >/dev/null 2>&1; then fail "Target new volume already exists: $target"; fi
  [[ " ${skip[*]+"${skip[*]}"} " != *" $key "* ]] || { [[ $volume != "$db_volume" ]] || fail 'Cannot skip database volume'; continue; }
  copy_volumes+=("$volume"); copy_keys+=("$mapped_key")
done
[[ -n $db_key ]] || fail 'Volume list must include the database volume'
if [[ $layout == install ]]; then
  [[ ! -e $root/compose.yaml.pre-v0.4.0 ]] || fail 'Pre-cutover compose file already exists'
  [[ -f $bundle/manifest.json && -f $bundle/compose.yaml && -f $bundle/SHA256SUMS ]] || fail 'Run the bundled script from an extracted v0.4.x bundle'
  data bundle "$bundle" || fail 'Bundle integrity verification failed'
fi
# Target-config preflight, dry run or not, before any lock, state file or Docker change (#259):
# a refusal here leaves the state directory empty. The run repeats it under the lock below.
[[ $layout != install ]] || files=(-f "$bundle/compose.yaml")
# Compose may reread --env-file. Use private, seekable files; no installation writes.
dry_dir=$(mktemp -d)
trap 'rm -rf -- "$dry_dir"' EXIT
trap 'exit 130' INT; trap 'exit 143' TERM; trap 'exit 129' HUP
data rewrite "$env_file" "$new" > "$dry_dir/env"
chmod 600 "$dry_dir/env"
dc "$dry_dir/env" config --format json > "$dry_dir/config.json"
data config "$dry_dir/config.json" "$new" \
  <(for key in "${copy_keys[@]}"; do printf '%s\t%s\n' "$key" "${new}_$key"; done) "$image" "$db_key" "$mount" "$new_db" "$old_db" > /dev/null
rm -rf -- "$dry_dir"
trap - EXIT INT TERM HUP
log "PLAN $layout: stop $old writers; verified quiescent backup; copy ${#copy_volumes[@]} volumes to $new; rename copied database $old_db to $new_db and roles; atomic env rewrite; start database and migrations; compare project sequences and baselines before the app starts; start/probe."
log 'Old containers/volumes remain intact. Installation/check-out directory and site paths stay in place.'
"$dry" && { log 'DRY RUN: preflight passed; no changes'; exit 0; }
# Serialize cutovers at this site. Only non-dry execution creates files, after the preflight above.
[[ ! -L $state_base/.cutover-v0.4.0.lock && ! -L $state_base/.cutover-v0.4.0 ]] || fail 'Cutover state/lock must not be symlinks'
exec 9>"$state_base/.cutover-v0.4.0.lock"; flock -n 9 || fail 'Another cutover holds the lock'
[[ ! -e $marker && ! -L $marker && ! -e $env_file.pre-v0.4.0 && ! -L $env_file.pre-v0.4.0 ]] || fail 'Second run after lock acquisition'
run_id=$(date -u +%Y%m%dT%H%M%S)-$$
state=$state_base/.cutover-v0.4.0/$run_id
mkdir -p -- "$state"; chmod 700 "$state_base/.cutover-v0.4.0" "$state"
# Secret-bearing temporaries exist from here; remove them on every exit until rollback takes over.
trap 'rm -f -- "$state/env-target" "$state/target-config.json"' EXIT
trap 'exit 130' INT; trap 'exit 143' TERM; trap 'exit 129' HUP
printf '%s\n' "$old" > "$state/old-project"; printf '%s\n' "$new" > "$state/new-project"
printf '%s\n' "$pg" > "$state/old-postgres"
printf '%s\n' "$old_db" > "$state/old-db"; printf '%s\n' "$new_db" > "$state/new-db"
printf '%s\n' "$old_containers" > "$state/old-containers"; printf '%s\n' "$old_running" > "$state/old-running"
docker_cmd network ls -q --filter "label=com.docker.compose.project=$old" > "$state/old-networks"
: > "$state/old-volumes"; : > "$state/mapping"
for i in "${!old_volumes[@]}"; do printf '%s\t%s\n' "${old_volumes[i]}" "${mapped_keys[i]}" >> "$state/old-volumes"; done
for key in "${copy_keys[@]}"; do printf '%s\t%s\n' "$key" "${new}_$key" >> "$state/mapping"; done
data rewrite "$env_file" "$new" > "$state/env-target"
# Compose config is fully resolved under a clean environment, with the rewritten file.
if [[ $layout == install ]]; then files=(-f "$bundle/compose.yaml"); fi
dc "$state/env-target" config --format json > "$state/target-config.json"
target_image=$(data config "$state/target-config.json" "$new" "$state/mapping" "$image" "$db_key" "$mount" "$new_db" "$old_db")
# Resolved Compose configuration contains secrets; keep it private and remove it immediately.
rm "$state/target-config.json"
[[ -n $backup_dir ]] || backup_dir=$state_base/backups/pre-v0.4.0
mkdir -p -- "$backup_dir"; chmod 700 "$backup_dir"
backup=$backup_dir/scopedelta-pre-v0.4.0-$run_id.dump
stopped=false success=false temp='' env_saved=false files_saved=false
saved_files=()
# EXIT covers explicit refusals, ERR, and signals; rollback runs once in the main shell.
rollback() {
  local rc=$? bad=0 resource kind
  local query=()
  trap - EXIT; trap '' INT TERM HUP
  set +e
  if "$stopped" && ! "$success"; then
    log 'CUTOVER FAILED: restoring the untouched old stack' >&2
    # New project was proven empty. Services keep their normal Compose config hash.
    # Direct helper containers also carry the run label. Never compose down.
    for kind in container network volume; do
      case "$kind" in
        container) query=(ps -aq) ;;
        network) query=(network ls -q) ;;
        volume) query=(volume ls -q) ;;
      esac
      if ! resources=$(docker_cmd "${query[@]}" --filter "label=com.docker.compose.project=$new"); then bad=1; continue; fi
      if [[ $kind == container ]]; then
        helpers=$(docker_cmd "${query[@]}" --filter "label=io.scopesigma.cutover.run=$run_id") || bad=1
        resources=$(printf '%s\n%s\n' "$resources" "$helpers" | sort -u)
      fi
      while IFS= read -r resource; do
        [[ -n $resource ]] || continue
        if [[ $kind == container ]]; then docker_cmd rm -f "$resource" >> "$state/rollback.log" 2>&1 || bad=1
        else docker_cmd "$kind" rm "$resource" >> "$state/rollback.log" 2>&1 || bad=1; fi
      done <<< "$resources"
    done
    if "$env_saved"; then cp -p -- "$env_file.pre-v0.4.0" "$env_file.rollback" && mv -f -- "$env_file.rollback" "$env_file" || bad=1; fi
    if "$files_saved"; then
      for resource in "${saved_files[@]}"; do
        if [[ -f $state/previous/$resource ]]; then cp -p -- "$state/previous/$resource" "$root/$resource" || bad=1
        else rm -f -- "$root/$resource" || bad=1; fi
      done
    fi
    # Database first, then the remaining old containers (plain docker start ignores depends_on).
    docker_cmd start "$pg" >> "$state/rollback.log" 2>&1 || bad=1
    while IFS= read -r resource; do
      [[ $resource == "$pg" ]] || docker_cmd start "$resource" >> "$state/rollback.log" 2>&1 || bad=1
    done < "$state/old-running"
    probe scopedelta || bad=1
    if ((bad==0)); then
      rm -f -- "$env_file.pre-v0.4.0" "$root/compose.yaml.pre-v0.4.0"
      log 'ROLLBACK OK: same old containers restarted; old health/database available. Retry is allowed.' >&2
    else log "ROLLBACK INCOMPLETE: inspect $state/rollback.log; preserved pre-cutover files; do not retry." >&2; fi
    printf 'rollback=%s\n' "$bad" >> "$state/journal"
    rc=1
  fi
  rm -f -- "$state/env-target" "$state/target-config.json"
  exit "$rc"
}
trap rollback EXIT
trap 'exit 130' INT; trap 'exit 143' TERM; trap 'exit 129' HUP
sql() { docker_cmd exec -i "$1" psql -X -v ON_ERROR_STOP=1 -qAt -U "$2" -d "$3"; }
snapshot() {
  sql "$1" "$2" "$3" <<'SQL'
SELECT json_build_object('projects',(SELECT count(*) FROM projects),'sequences',(SELECT coalesce(json_agg(row_to_json(p) ORDER BY p.id),'[]'::json) FROM (SELECT id, max(change_sequence) AS change_sequence FROM projects GROUP BY id) p),'baselines',(SELECT count(*) FROM baselines));
SQL
}
log '1/7 Loading target images and checking the PostgreSQL major'
if [[ $layout == install ]]; then docker_cmd load --input "$bundle/images.tar" > "$state/image-load.log"; fi
old_version=$(docker_cmd exec "$pg" postgres --version)
new_version=$(docker_cmd run --rm --pull never --network none --label "io.scopesigma.cutover.run=$run_id" --entrypoint postgres "$target_image" --version)
[[ $old_version =~ PostgreSQL\)\ ([0-9]+) ]] || fail 'Cannot discover old PostgreSQL major'
old_major=${BASH_REMATCH[1]}
[[ $new_version =~ PostgreSQL\)\ ([0-9]+) ]] || fail 'Cannot discover target PostgreSQL major'
[[ ${BASH_REMATCH[1]} == "$old_major" ]] || fail 'PostgreSQL major upgrades are not supported'
log '2/7 Stopping old writers; taking the verified quiescent backup and data snapshot'
stopped=true
while IFS= read -r id; do [[ $id == "$pg" ]] || docker_cmd stop "$id" >/dev/null; done <<< "$old_running"
# Writers are stopped: the backup and data-before.json describe the same database state.
docker_cmd exec "$pg" pg_dump -U "$old_owner" -d "$old_db" -Fc > "$backup.partial"
docker_cmd exec -i "$pg" pg_restore --list < "$backup.partial" > /dev/null
mv -- "$backup.partial" "$backup"; sha256sum "$backup" > "$backup.sha256"
printf 'backup=%s\n' "$backup" >> "$state/journal"
snapshot "$pg" "$old_owner" "$old_db" > "$state/data-before.json"
docker_cmd stop "$pg" >/dev/null
printf 'stopped\n' >> "$state/journal"
log '3/7 Copying volumes with old mounts read-only and verifying every file'
for i in "${!copy_volumes[@]}"; do
  target=${new}_${copy_keys[i]}
  docker_cmd volume create --label "com.docker.compose.project=$new" --label "com.docker.compose.volume=${copy_keys[i]}" --label "io.scopesigma.cutover.run=$run_id" "$target" >/dev/null
  [[ $(docker_cmd volume inspect --format '{{index .Labels "io.scopesigma.cutover.run"}}' "$target") == "$run_id" ]] || fail 'Volume creation raced with another owner; refusing copy'
  printf 'volume=%s\n' "$target" >> "$state/journal"
  # shellcheck disable=SC2016 # The helper container expands this shell program.
  docker_cmd run --rm --pull never --network none --label "io.scopesigma.cutover.run=$run_id" --mount "type=volume,src=${copy_volumes[i]},dst=/source,readonly" --mount "type=volume,src=$target,dst=/target" --entrypoint sh "$image" -ec '
    set -o pipefail
    test -z "$(ls -A /target)"
    cp -a /source/. /target/
    fingerprint() { (cd "$1"; find . -type f -exec sha256sum {} \; | LC_ALL=C sort; find . -type l -exec ls -ld {} \; | LC_ALL=C sort) | sha256sum; }
    test "$(fingerprint /source)" = "$(fingerprint /target)"
  '
done
[[ ${CUTOVER_FAIL_AFTER:-} != copy ]] || fail 'Injected failure after copy'
log '4/7 Renaming only the copied database/roles and resetting passwords'
temp=cutovertmp-$run_id
# No published ports. Start precisely the old PostgreSQL image against the copied PGDATA.
docker_cmd run -d --pull never --name "$temp" --network none --label "io.scopesigma.cutover.run=$run_id" --mount "type=volume,src=${new}_$db_key,dst=$mount" -e "PGDATA=$pgdata" --entrypoint sh "$image" -ec 'printf "local all all trust\nhost all all 127.0.0.1/32 scram-sha-256\nhost all all ::1/128 scram-sha-256\n" > /tmp/cutover-pg_hba.conf; chmod 644 /tmp/cutover-pg_hba.conf; exec docker-entrypoint.sh postgres -c hba_file=/tmp/cutover-pg_hba.conf' > /dev/null
for ((i=0;i<60;i++)); do
  if docker_cmd exec "$temp" pg_isready -U "$old_owner" -d postgres >/dev/null 2>&1; then break; fi
  sleep 1
done
temp_role=cutover_${run_id//[^a-zA-Z0-9]/_}
printf 'SHOW password_encryption;\nSELECT rolname, CASE WHEN rolpassword LIKE '\''SCRAM-SHA-256$%%'\'' THEN '\''SCRAM'\'' WHEN rolpassword LIKE '\''md5%%'\'' THEN '\''MD5'\'' ELSE '\''OTHER'\'' END FROM pg_authid WHERE rolname IN ('\''%s'\'', '\''scopedelta_app'\'', '\''scopedelta_purge'\'') ORDER BY rolname;\n' "$old_owner" | sql "$temp" "$old_owner" postgres > "$state/password-types-before.txt"
cat "$state/password-types-before.txt"
printf 'CREATE ROLE "%s" LOGIN SUPERUSER;\n' "$temp_role" | sql "$temp" "$old_owner" postgres > "$state/roles.log" 2>&1
data rename-sql "$state/env-target" "$old_owner" "$old_db" "$new_db" | sql "$temp" "$temp_role" postgres >> "$state/roles.log" 2>&1
printf 'DROP ROLE "%s";\nSHOW password_encryption;\nSELECT rolname, CASE WHEN rolpassword LIKE '\''SCRAM-SHA-256$%%'\'' THEN '\''SCRAM'\'' WHEN rolpassword LIKE '\''md5%%'\'' THEN '\''MD5'\'' ELSE '\''OTHER'\'' END FROM pg_authid WHERE rolname IN ('\''%s'\'', '\''scopesigma_app'\'', '\''scopesigma_purge'\'') ORDER BY rolname;\n' "$temp_role" "$new_owner" | sql "$temp" "$new_owner" "$new_db" > "$state/password-types.txt"
cat "$state/password-types.txt"
for spec in "$new_owner:POSTGRES_PASSWORD:${new_owner}_local_only" scopesigma_app:APP_DB_PASSWORD:scopesigma_app_local_only scopesigma_purge:PURGE_DB_PASSWORD:scopesigma_purge_local_only; do
  IFS=: read -r role key default <<< "$spec"
  # shellcheck disable=SC2016 # The PostgreSQL container reads the password from stdin.
  data password "$state/env-target" "$key" "$default" | docker_cmd exec -i "$temp" sh -ec 'IFS= read -r PGPASSWORD; export PGPASSWORD; exec psql -X -w -h 127.0.0.1 -U "$1" -d "$2" -qAtc "SELECT 1"' sh "$role" "$new_db" > /dev/null 2>&1
  # shellcheck disable=SC2016 # Expanded inside the container, never on the host.
  if printf 'intentionally-invalid-%s\n' "$run_id" | docker_cmd exec -i "$temp" sh -ec 'IFS= read -r PGPASSWORD; export PGPASSWORD; exec psql -X -w -h 127.0.0.1 -U "$1" -d "$2" -qAtc "SELECT 1"' sh "$role" "$new_db" > /dev/null 2>&1; then fail "TCP password authentication is not enforced for $role"; fi
  log "TCP password login verified: $role"
done
snapshot "$temp" "$new_owner" "$new_db" > "$state/data-copy.json"
cmp "$state/data-before.json" "$state/data-copy.json"
docker_cmd stop "$temp" >/dev/null; docker_cmd rm "$temp" >/dev/null; temp=
log '5/7 Keeping pre-cutover files and atomically replacing the environment'
cp -p -- "$env_file" "$env_file.pre-v0.4.0"; env_saved=true
cp -- "$state/env-target" "$env_file.next"; chmod 600 "$env_file.next"; mv -- "$env_file.next" "$env_file"
if [[ $layout == install ]]; then
  mkdir "$state/previous"
  saved_files=(compose.yaml manifest.json INSTALL.md LICENSE LICENSING.md THIRD_PARTY_NOTICES.md installation.json)
  for file in "${saved_files[@]}"; do [[ ! -e $root/$file ]] || cp -p -- "$root/$file" "$state/previous/$file"; done
  files_saved=true
  cp -p -- "$root/compose.yaml" "$root/compose.yaml.pre-v0.4.0"
  for file in "${saved_files[@]}"; do [[ $file == installation.json ]] || cp -- "$bundle/$file" "$root/$file"; done
  data record "$root" "$bundle"
  files=(-f "$root/compose.yaml")
fi
[[ ${CUTOVER_FAIL_AFTER:-} != env ]] || fail 'Injected failure after env'
record_resources() {
  docker_cmd ps -aq --filter "label=com.docker.compose.project=$new" > "$state/created-containers"
  docker_cmd network ls -q --filter "label=com.docker.compose.project=$new" > "$state/created-networks"
  docker_cmd volume ls -q --filter "label=com.docker.compose.project=$new" > "$state/created-volumes"
}
log '6/7 Starting the target database and migrations; comparing retained data before the app starts'
dc "$env_file" up -d --no-build --pull never --wait --wait-timeout 180 postgres
# Migrations are one-shot; do not start unrelated dev services in a served checkout.
dc "$env_file" up -d --no-deps --no-build --pull never migrate
dc "$env_file" wait migrate
record_resources
[[ ${CUTOVER_FAIL_AFTER:-} != migrate ]] || fail 'Injected failure after migrate'
# No app container and no published app port exist yet, so no user write can race this comparison.
new_pg=$(docker_cmd ps -q --filter "label=com.docker.compose.project=$new" --filter label=com.docker.compose.service=postgres)
[[ -n $new_pg && $new_pg != *$'\n'* ]] || fail 'Exactly one running new postgres is required'
snapshot "$new_pg" "$new_owner" "$new_db" > "$state/data-after.json"
cmp "$state/data-before.json" "$state/data-after.json" || fail 'Project sequences/baseline count changed'
log '7/7 Starting the target app and probing health, database and Host'
dc "$env_file" up -d --no-deps --no-build --pull never --wait --wait-timeout 180 "$app"
record_resources
[[ ${CUTOVER_FAIL_AFTER:-} != start ]] || fail 'Injected failure after start'
probe scopesigma || fail 'New stack health/database/service probe failed'
rejected=$(curl -sS --max-time 10 -w '\n%{http_code}' -H 'Host: wrong-host.invalid' "$url/api/health")
[[ ${rejected##*$'\n'} == 403 && $rejected == *HOST_REJECTED* ]] || fail 'Wrong Host was not refused'
printf 'complete\n' >> "$state/journal"
printf '%s\n' "$state" > "$marker.next"; mv -- "$marker.next" "$marker"; success=true
log "CUTOVER OK. Evidence: $state. Old resources retained. Take a fresh backup of the new installation."
