#!/usr/bin/env bash
# Shared release integrity, isolated Docker and probe helpers.
fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }
docker_cmd() { env -i PATH="$PATH" HOME="${HOME:-/tmp}" docker --context default "$@"; }
version_at_least() {
  local have=${1#v} need=$2 first
  have=${have%%-*}
  [[ $have =~ ^[0-9]+\.[0-9]+(\.[0-9]+)?$ ]] || return 1
  first=$(printf '%s\n%s\n' "$need" "$have" | sort -V | head -n 1)
  [[ $first == "$need" ]]
}

# Before any image executes, accept only the builder's exact files-array layout.
# This is deliberately not a general JSON parser. Full JSON validation follows
# checksum verification and docker load, using the shipped runtime's Node.
validate_checksums() {
  local file names
  for file in SHA256SUMS manifest.json; do
    [[ -f $file && ! -L $file ]] || fail "Missing regular bundle file: $file"
  done
  names=$(LC_ALL=C awk '
    /^  "files": \[$/ { if (started++) bad=1; active=1; next }
    active && /^  \],$/ { active=0; ended++; if (!last) bad=1; next }
    active {
      if (last || $0 !~ /^    "[A-Za-z0-9][A-Za-z0-9._-]*",?$/) {bad=1; next}
      name=$0; sub(/^    "/,"",name); sub(/",?$/,"",name)
      if (seen[name]++ || name=="SHA256SUMS" || (previous!="" && name<=previous)) bad=1
      previous=name; last=($0 !~ /,$/); print name
    }
    END {
      n=split("images.tar compose.yaml install.sh release-common.sh manifest.json INSTALL.md LICENSE LICENSING.md THIRD_PARTY_NOTICES.md",floor," ")
      for(i=1;i<=n;i++) if(!(floor[i] in seen)) bad=1
      exit !(started==1 && ended==1 && !active && !bad)
    }
  ' manifest.json) || fail 'Invalid manifest files list; nothing was installed.'
  mapfile -t bundle_files <<< "$names"
  for file in "${bundle_files[@]}"; do
    [[ -f $file && ! -L $file ]] || fail "Missing regular bundle file: $file"
  done
  # Exactly one terminated, lowercase text-mode record per listed file.
  [[ $(tail -c 1 SHA256SUMS | od -An -tu1 | tr -d ' \n') == 10 ]] || fail 'Invalid SHA256SUMS entries; nothing was installed.'
  LC_ALL=C awk -v names="$names" '
    BEGIN {count=split(names,list,"\n"); for(i=1;i<=count;i++) allowed[list[i]]=1}
    {records++; hash=substr($0,1,64); name=substr($0,67)
     if(length(hash)!=64 || hash ~ /[^0-9a-f]/ || substr($0,65,2)!="  " || !(name in allowed) || seen[name]++) bad=1}
    END {exit !(records==count && !bad)}
  ' SHA256SUMS || fail 'Invalid SHA256SUMS entries; nothing was installed.'
  sha256sum --check --strict SHA256SUMS || fail 'Bundle checksum verification failed; nothing was installed.'
}

validate_manifest() {
  local name_args=(--name "${project}-manifest-check")
  [[ ${1:-} != --anonymous ]] || name_args=()
  docker_cmd run --rm --pull never -i "${name_args[@]}" --network none --entrypoint node "$runtime_image" -e '
const m=JSON.parse(require("fs").readFileSync(0,"utf8"));
const semver=v=>typeof v==="string"&&/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-(0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(\.(0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*)?$/.test(v);
const hex=(v,n)=>typeof v==="string"&&new RegExp("^[a-f0-9]{"+n+"}$").test(v);
const assert=v=>{if(!v)throw Error("Invalid manifest")};
assert(m.formatVersion===2&&m.platform==="linux/amd64"&&hex(m.revision,40));
assert(["RELEASE","NOT A RELEASE"].includes(m.releaseStatus));
assert(typeof m.label==="string"&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(m.label));
assert(m.releaseStatus==="RELEASE" ? semver(m.version)&&m.tag==="v"+m.version&&m.label===m.tag : m.tag===null&&(m.version===null||semver(m.version)));
assert(Array.isArray(m.migrations)&&Number.isInteger(m.migrationCount)&&m.migrationCount>=1&&m.migrationCount===m.migrations.length);
const tags=new Set();
for(const e of m.migrations){assert(e&&Object.keys(e).sort().join() === "hash,tag"&&typeof e.tag==="string"&&/^[A-Za-z0-9_-]+$/.test(e.tag)&&hex(e.hash,64)&&!tags.has(e.tag));tags.add(e.tag)}
assert(semver(m.minimumUpdateFrom)&&Array.isArray(m.knownSources)&&m.knownSources.length>0);
for(const e of m.knownSources)assert(e&&Object.keys(e).sort().join()==="composeSha256,revision,tag,version"&&semver(e.version)&&e.tag==="v"+e.version&&hex(e.revision,40)&&hex(e.composeSha256,64));
assert(Array.isArray(m.envDefaults)&&m.envDefaults.length>0);
const keys=new Set();
for(const e of m.envDefaults){
 assert(e&&typeof e.key==="string"&&/^[A-Z][A-Z0-9_]*$/.test(e.key)&&!keys.has(e.key)); keys.add(e.key);
 assert(["generated-secret","install-time","safe-default","commented-placeholder"].includes(e.kind));
 const valued=["safe-default","commented-placeholder"].includes(e.kind);
 assert(Object.keys(e).sort().join()===(valued?"key,kind,value":"key,kind"));
 if(valued)assert(typeof e.value==="string"&&!/[\r\n]/.test(e.value));
}
assert(JSON.stringify(m.files)===JSON.stringify(process.argv.slice(1)));
console.log(m.revision);console.log(m.migrationCount);console.log(m.releaseStatus);
console.log(m.version===null?"":m.version);console.log(m.label);
for(const role of ["runtime","migration","operations","postgres"]){const i=m.images[role];assert(typeof i.name==="string"&&i.name.startsWith("scopesigma-release-"+role+":")&&/^sha256:[a-f0-9]{64}$/.test(i.id));console.log(i.name+" "+i.id)}
' "${bundle_files[@]}" < manifest.json
}

probe_installation() {
compose exec -T app node --input-type=module - "$revision" "$migration_count" "$hostname:$port" "$demo" <<'JS'
const [revision,count,host,demo]=process.argv.slice(2);
import http from 'node:http';
function request(path, hostname=host) {
  return new Promise((resolve,reject)=>{
    const req=http.get({hostname:'127.0.0.1',port:3000,path,headers:{host:hostname},timeout:10000},res=>{
      let body=''; res.setEncoding('utf8');
      res.on('data',chunk=>{body+=chunk; if(body.length>1048576)req.destroy(Error('Probe response too large'));});
      res.on('error',reject);
      res.on('end',()=>resolve({status:res.statusCode,json:()=>JSON.parse(body),text:()=>body}));
    });
    req.on('timeout',()=>req.destroy(Error('Probe timeout'))); req.on('error',reject);
  });
}
let probe='health/readiness';
try {
  let r=await request('/api/health'), b=await r.json();
  if(r.status!==200||b.status!=='ok'||b.database?.status!=='available')throw Error();
  console.log('PROBE OK health/readiness');
  probe='About revision and migration count'; r=await request('/api/about'); b=await r.json();
  if(r.status!==200||b.sourceRevision!==revision||b.migration?.status!=='available'||b.migration.appliedCount!==Number(count))throw Error();
  console.log('PROBE OK About revision '+revision+'; migrations '+count);
  probe='Projects page'; r=await request('/'); if(r.status!==200)throw Error();
  if(demo==='yes') {
    probe='synthetic demo project'; r=await request('/api/projects'); b=await r.json();
    if(r.status!==200||!Array.isArray(b)||!b.some(p=>p.code==='DEMO-LINE'))throw Error();
    console.log('PROBE OK synthetic demo project DEMO-LINE');
  }
  const rejectedHost=host.split(':')[0]==='wrong-host.invalid'?'other-host.invalid':'wrong-host.invalid';
  probe='wrong Host refusal'; r=await request('/api/health',rejectedHost); b=await r.text();
  if(r.status!==403||!b.includes('HOST_REJECTED'))throw Error();
  console.log('PROBE OK wrong Host refused (403 HOST_REJECTED)');
} catch { console.error('PROBE FAIL '+probe); process.exitCode=1; }
JS
}
