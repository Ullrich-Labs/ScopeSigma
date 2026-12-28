#!/usr/bin/env bash
# Builds offline-installable artifacts; never selects a deployment Compose project.
set -euo pipefail
umask 077
fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }
usage() {
  cat <<'HELP'
Usage: scripts/build-release-bundle.sh <tag> [--out <directory>] [--keep-images]
       scripts/build-release-bundle.sh --allow-untagged <label> [--out <directory>] [--keep-images] [--test-version <semver>] [--test-migration fail|commit]
       scripts/build-release-bundle.sh --list-context
--list-context prints NUL-separated repository-relative build input paths and exits.
It needs only Git and Python 3, accepts a dirty tree, and creates no build artifacts.
A release needs a clean checkout with HEAD exactly at the named tag.
Set SCOPESIGMA_RELEASE_SIGNING_KEY to the absolute path of the private signing
key outside the checkout. Tagged builds require OpenSSL and a successful signature.
The testing override accepts local changes and always marks the result NOT A RELEASE.
Default output: ${HOME}/scopesigma-bundles (outside the checkout).
After `docker save` the builder removes the image references it created in this run
(scopesigma-release-*:<this run's tag>); --keep-images leaves them in the local Docker store.
Build prerequisites: Linux amd64, Bash, Git, Docker/buildx, Python 3, GNU tar,
sha256sum and gzip. Serialize builds on a shared host with its gate lock.
HELP
}
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
# One build-input allowlist for both inspection and the actual Docker context.
# Never select reports, input, credentials, Git, workbooks, caches or environment files.
list_context() {
  python3 - "$root" <<'PYCONTEXT'
import pathlib, subprocess, sys
root = pathlib.Path(sys.argv[1])
roots = ['src', 'scripts', 'drizzle', 'public']
files = ['Dockerfile', '.dockerignore', 'LICENSE', 'LICENSING.md', 'THIRD_PARTY_NOTICES.md', 'package.json', 'pnpm-lock.yaml',
         'pnpm-workspace.yaml', 'tsconfig.json', 'next-env.d.ts', 'next.config.ts',
         'postcss.config.mjs']
# Git's file list also excludes ignored artifacts nested under source directories.
files.extend(subprocess.check_output(['git', '-C', str(root), 'ls-files',
    '--cached', '--others', '--exclude-standard', '-z', '--', *roots]).decode().split('\0'))
# Test-only runners and fixture-dependent report/demo helpers are not release inputs.
unused = {'scripts/dev/run-unit-tests.ts', 'scripts/dev/unit-test-runner.ts', 'scripts/dev/m3-generate-reports.ts', 'scripts/dev/m7-synthetic-preview.ts',
          'scripts/dev/m7-performance.ts', 'scripts/dev/m7-vocabulary-performance.ts',
          'scripts/demo/baseline-delta-demo.ts', 'scripts/demo/calculation-review-demo.ts',
          'src/application/synthetic-delta-workspace.ts',
          'src/application/synthetic-review-workspace.ts',
          'src/application/synthetic-project.ts',
          'src/verification/m3-evidence.ts'}
selected = []
for name in sorted(set(files)):
    if name in unused:
        continue
    if not name:
        continue
    source = root / name
    if source.is_symlink():
        raise SystemExit('Refusing symlink in build inputs: ' + name)
    if not source.is_file():
        continue
    parts = pathlib.PurePath(name).parts
    if any(p.startswith('.') or p in ('node_modules', '__fixtures__', 'fixtures', '__tests__') for p in parts) and name != '.dockerignore':
        continue
    if '.test.' in name or '.spec.' in name or source.suffix.lower() in ('.xlsx', '.xls', '.dump', '.log', '.csv', '.tsv'):
        continue
    selected.append(name)
sys.stdout.buffer.write(b"".join(name.encode() + b"\0" for name in selected))
PYCONTEXT
}
if [[ ${1:-} == --list-context ]]; then
  [[ $# == 1 ]] || fail '--list-context takes no other arguments.'
  list_context
  exit 0
fi
test_version='' version='' test_migration=''
label='' testing=false keep_images=false out=${HOME:-/tmp}/scopesigma-bundles
while (( $# )); do
  case "$1" in
    --allow-untagged) [[ $# -ge 2 && -z $label ]] || fail 'Provide one testing release label.'; testing=true; label=$2; shift 2 ;;
    --test-version) [[ $# -ge 2 ]] || fail '--test-version requires a semver.'; test_version=$2; shift 2 ;;
    --test-migration) [[ $# -ge 2 && $2 =~ ^(fail|commit)$ ]] || fail '--test-migration requires fail or commit.'; test_migration=$2; shift 2 ;;
    --out) [[ $# -ge 2 ]] || fail '--out requires a directory.'; out=$2; shift 2 ;;
    --keep-images) keep_images=true; shift ;;
    --help|-h) usage; exit 0 ;;
    --*) fail "Unknown option: $1" ;;
    *) [[ -z $label ]] || fail 'Provide only one tag.'; label=$1; shift ;;
  esac
done
[[ $label =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$ ]] || fail 'Invalid release label: use 1-64 ASCII letters, digits, dots, underscores or hyphens.'
# SemVer 2.0 without build metadata; the same pattern is used in the manifest checks below and in release-common.sh.
semver='^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-(0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(\.(0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*)?$'
[[ -z $test_migration || $testing == true ]] || fail '--test-migration requires --allow-untagged; release builds cannot contain injected migrations.'
if "$testing"; then
  [[ -z $test_version || $test_version =~ $semver ]] || fail 'Invalid --test-version semver.'
  version=$test_version
else
  [[ -z $test_version ]] || fail '--test-version requires --allow-untagged.'
  [[ ${label#v} =~ $semver && $label == v* ]] || fail 'Release tag must be v<semver>.'
  version=${label#v}
fi
cd -- "$root"
[[ ! -e drizzle/9999_update_test_only.sql ]] || fail 'Test-only migrations must not exist in the source checkout.'
revision=$(git rev-parse HEAD)
committed_at=$(git show -s --format=%cI HEAD)
dirty=false
checkout_state=$(git status --porcelain --untracked-files=all) || fail 'Cannot inspect checkout cleanliness.'
[[ -z $checkout_state ]] || dirty=true
if ! "$testing"; then
  tag_revision=$(git rev-parse --verify --quiet "refs/tags/$label^{commit}") || fail "Missing tag: $label"
  [[ $dirty == false ]] || fail 'Dirty checkout: commit all changes before building a release.'
  [[ $revision == "$tag_revision" ]] || fail "HEAD is not at tag $label."
  command -v openssl >/dev/null || fail 'Missing build prerequisite: openssl'
  [[ ${SCOPESIGMA_RELEASE_SIGNING_KEY:-} == /* ]] \
    || fail 'Set SCOPESIGMA_RELEASE_SIGNING_KEY to an absolute private key path.'
  signing_key=$(realpath -e -- "$SCOPESIGMA_RELEASE_SIGNING_KEY" 2>/dev/null) \
    || fail 'Cannot resolve the configured signing key.'
  [[ -f $signing_key && -r $signing_key && $signing_key != "$root/"* ]] \
    || fail 'The signing key must be a readable regular file outside the checkout.'
fi
for tool in docker python3 tar gzip sha256sum; do command -v "$tool" >/dev/null || fail "Missing build prerequisite: $tool"; done
[[ $(uname -s) == Linux && $(uname -m) == x86_64 ]] || fail 'Build on Linux x86_64 (linux/amd64).'
[[ -z ${DOCKER_HOST:-} && -z ${DOCKER_CONTEXT:-} ]] || fail 'Unset DOCKER_HOST/DOCKER_CONTEXT; use the local Docker daemon.'
docker info >/dev/null 2>&1 || fail 'Docker daemon is not reachable by the current user.'
mkdir -p -- "$out"
out=$(cd -- "$out" && pwd -P)
[[ $out != "$root" && $out != "$root/"* ]] || fail '--out must be outside the checkout.'
built_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
image_tag="$label-$revision"
filename="scopesigma-$label-linux-amd64.tar.gz"
if "$testing"; then
  image_tag="test-$label-${revision:0:12}-$(date -u +%Y%m%d%H%M%S)-$$"
  filename="scopesigma-NOT-A-RELEASE-$image_tag-linux-amd64.tar.gz"
fi
for asset in "$filename" "$filename.sha256" "$filename.sha256.sig"; do
  [[ ! -e $out/$asset && ! -L $out/$asset ]] || fail "Output already exists: $out/$asset"
done
# Ownership boundary: this run may remove only image references it creates. Refuse when any
# reference it would tag already exists (for example kept by an earlier --keep-images run).
for name in runtime migration operations postgres build-migration build-operations; do
  reference="scopesigma-release-$name:$image_tag"
  existing=$(docker image ls --quiet --filter "reference=$reference") \
    || fail "Could not query Docker for image $reference; nothing was built."
  [[ -z $existing ]] \
    || fail "Image $reference already exists. Remove it first (docker image rm $reference) or keep using it; this builder never reuses or removes images it did not create."
done
staging=$(mktemp -d "$out/.scopesigma-build.XXXXXX")
raw_images=() images=()
cleanup() {
  local code=$?
  trap - EXIT
  for image in "${raw_images[@]}"; do docker image rm "$image" >/dev/null 2>&1 || true; done
  # Only the exact references this run tagged; `images.tar` already holds them.
  if ! "$keep_images"; then
    for image in "${images[@]}"; do docker image rm "$image" >/dev/null 2>&1 || true; done
  fi
  rm -rf -- "$staging"
  exit "$code"
}
trap cleanup EXIT
context="$staging/context" bundle="$staging/bundle"
mkdir "$context" "$bundle"
# Materialize exactly the selection exposed by --list-context. Keep enumeration
# failure visible (process substitution would hide its exit status).
list_context > "$staging/context-files"
python3 - "$root" "$context" "$staging/context-files" <<'PYCOPY'
import pathlib, shutil, sys
root, dest, listing = map(pathlib.Path, sys.argv[1:])
for name in ('src', 'scripts', 'drizzle', 'public'):
    (dest / name).mkdir(exist_ok=True)
for name in listing.read_bytes().decode().split('\0'):
    if name:
        target = dest / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(root / name, target)
PYCOPY
# About must identify the bundle, including an untagged candidate. Render only
# the disposable build context, leaving the working source label untouched.
python3 - "$context/src/shared/about-format.ts" "$label" <<'PYLABEL'
import pathlib,re,sys
p=pathlib.Path(sys.argv[1]);text=p.read_text()
text,n=re.subn(r'export const RELEASE_LABEL = "[^"\n]*";',lambda _: 'export const RELEASE_LABEL = '+__import__('json').dumps(sys.argv[2])+';',text)
if n!=1: raise SystemExit('Cannot render the bundle About label')
p.write_text(text)
PYLABEL
# Test migrations exist only in this temporary context, never in the checkout.
standalone_context=bundle
# Admission above makes it impossible for a release build to inject one.
if [[ -n $test_migration ]]; then
  standalone_context=test-migration-bundle
  python3 - "$context" "$test_migration" <<'PYTEST'
import json,pathlib,sys
root=pathlib.Path(sys.argv[1]);journal=root/'drizzle/meta/_journal.json'
j=json.loads(journal.read_text());last=j['entries'][-1]
entry={**last,'idx':last.get('idx',len(j['entries'])-1)+1,'when':last.get('when',0)+1000,'tag':'9999_update_test_only'}
j['entries'].append(entry);journal.write_text(json.dumps(j,indent=2)+'\n')
sql='CREATE TABLE public.scopesigma_update_test_only (id integer);\n'
if sys.argv[2]=='fail': sql+='--> statement-breakpoint\nSELECT 1/0;\n'
(root/'drizzle/9999_update_test_only.sql').write_text(sql)
PYTEST
fi
# This digest records the exact permitted build inputs, including dirty test inputs.
context_sha=$(tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner -cf - -C "$context" . | sha256sum | awk '{print $1}')
for target in runtime migration operations; do
  image="scopesigma-release-$target:$image_tag"
  if [[ $target == runtime ]]; then
    docker build --platform linux/amd64 --target runtime --build-arg "STANDALONE_BUILD_CONTEXT=$standalone_context" --tag "$image" "$context"
  else
    raw="scopesigma-release-build-$target:$image_tag"
    raw_images+=("$raw")
    docker build --platform linux/amd64 --target "$target" --tag "$raw" "$context"
    docker build --platform linux/amd64 --build-arg "SOURCE_IMAGE=$raw" \
      --file "$context/scripts/release/Dockerfile.tools" --tag "$image" "$context"
  fi
  images+=("$image")
done
# Include PostgreSQL too: installation needs no registry or source access.
postgres="scopesigma-release-postgres:$image_tag"
docker build --platform linux/amd64 --tag "$postgres" - <<'DOCKER'
FROM postgres:19.0-alpine3.23@sha256:8b9e23fd0652e6857367455c41fd6624823995fa120a2f912222d29203ab1b6a
DOCKER
images+=("$postgres")
docker image inspect "${images[@]}" > "$staging/images.json"
python3 - "$context" "$bundle" "$staging/images.json" "$label" "$revision" "$committed_at" "$built_at" "$testing" "$dirty" "$context_sha" "$image_tag" "$version" "$filename" <<'PY'
import json, pathlib, sys, runpy, re
root, bundle, inspection = map(pathlib.Path, sys.argv[1:4])
label, revision, committed, built, testing, dirty, context_sha, image_tag, version, bundle_filename = sys.argv[4:]
migrations = runpy.run_path(str(root/'scripts/release/migration-hashes.py'))['migration_hashes'](root/'drizzle')
sources = json.loads((root/'scripts/release/update-sources.json').read_text())
env_defaults = json.loads((root/'scripts/release/env-defaults.json').read_text())
# Reject malformed committed metadata before publishing a bundle (explicit checks, not assert).
def check(ok, what):
    if not ok:
        raise SystemExit('Invalid release metadata: ' + what)
semver = r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-(0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(\.(0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*)?'
check(isinstance(sources, dict) and isinstance(sources.get('minimumUpdateFrom'), str)
      and re.fullmatch(semver, sources['minimumUpdateFrom']), 'minimumUpdateFrom')
check(isinstance(sources.get('knownSources'), list) and sources['knownSources'], 'knownSources')
for source in sources['knownSources']:
    check(isinstance(source, dict) and set(source) == {'version', 'tag', 'revision', 'composeSha256'}
          and all(isinstance(v, str) for v in source.values()), 'knownSources entry keys')
    check(re.fullmatch(semver, source['version']) and source['tag'] == 'v'+source['version']
          and re.fullmatch(r'[a-f0-9]{40}', source['revision'])
          and re.fullmatch(r'[a-f0-9]{64}', source['composeSha256']), 'knownSources entry values')
check(isinstance(env_defaults, list) and env_defaults
      and all(isinstance(e, dict) and isinstance(e.get('key'), str) for e in env_defaults), 'envDefaults')
check(len({e['key'] for e in env_defaults}) == len(env_defaults), 'envDefaults duplicate key')
for entry in env_defaults:
    check(re.fullmatch(r'[A-Z][A-Z0-9_]*', entry['key']), 'envDefaults key ' + entry['key'])
    check(entry.get('kind') in ('generated-secret', 'install-time', 'safe-default', 'commented-placeholder'), 'envDefaults kind')
    valued = entry['kind'] in ('safe-default', 'commented-placeholder')
    check(set(entry) == ({'key', 'kind', 'value'} if valued else {'key', 'kind'}), 'envDefaults entry keys')
    check(not valued or (isinstance(entry['value'], str) and not any(c in entry['value'] for c in '\r\n')), 'envDefaults value')
files = sorted(['images.tar', 'compose.yaml', 'cutover-scopesigma.sh', 'install.sh', 'release-common.sh', 'INSTALL.md', 'LICENSE', 'LICENSING.md', 'THIRD_PARTY_NOTICES.md', 'manifest.json', 'update.sh', 'update-support.mjs'])

images = json.loads(inspection.read_text())
roles = ['runtime', 'migration', 'operations', 'postgres']
manifest = dict(formatVersion=2, bundleFileName=bundle_filename, version=version or None, migrations=migrations,
                minimumUpdateFrom=sources["minimumUpdateFrom"], knownSources=sources["knownSources"],
                envDefaults=env_defaults, files=files, tag=None if testing == 'true' else label,
                label=label, releaseStatus='NOT A RELEASE' if testing == 'true' else 'RELEASE',
                revision=revision, sourceDirty=dirty, sourceCommittedAt=committed,
                builtAt=built, platform='linux/amd64', buildInputsSha256=context_sha,
                migrationCount=len(migrations),
                images={role: dict(name='scopesigma-release-'+role+':'+image_tag,
                                   id=im['Id'], digests=im.get('RepoDigests') or [])
                        for role, im in zip(roles, images, strict=True)})
(bundle/'manifest.json').write_text(json.dumps(manifest, indent=2)+'\n')
compose = (root/'scripts/release/compose.yaml').read_text()
for role, image in manifest['images'].items():
    compose = compose.replace('@'+role.upper()+'_IMAGE@', image['name'])
compose = compose.replace('@REVISION@', revision).replace('@COMMITTED_AT@', committed).replace('@SOURCE_DIRTY@', dirty)
(bundle/'compose.yaml').write_text(compose)
# Source-tree executions can cite the local reference. Shipped scripts link to
# the same document in the public repository without embedding a second slug.
repository_source = (root/'src/shared/product-name.ts').read_text()
repository_url = re.search(r'^export const SOURCE_REPOSITORY_URL = "(https://github\.com/[\w.-]+/[\w.-]+)";$', repository_source, re.M)
check(repository_url, 'public repository URL in src/shared/product-name.ts')
reference = 'docs/operations/SELF_HOSTING_REFERENCE.md#'
for relative in ('scripts/ops/cutover-scopesigma.sh', 'scripts/release/install.sh', 'scripts/release/update-support.mjs'):
    script = root/relative
    content = script.read_text()
    (bundle/script.name).write_text(content.replace(reference, f'{repository_url[1]}/blob/main/{reference}'))
PY
# The licence terms travel with every conveyed copy (AGPL); same files as the runtime image.
cp "$context/scripts/release/release-common.sh" "$context/scripts/release/update.sh" "$context/scripts/release/INSTALL.md" "$context/LICENSE" "$context/LICENSING.md" "$context/THIRD_PARTY_NOTICES.md" "$bundle/"
chmod 755 "$bundle/install.sh" "$bundle/update.sh" "$bundle/cutover-scopesigma.sh"
docker save --output "$bundle/images.tar" "${images[@]}"
# Use the very same manifest list for checksum records.
mapfile -t bundle_files < <(python3 -c 'import json,sys; print("\n".join(json.load(open(sys.argv[1]))["files"]))' "$bundle/manifest.json")
# Every shipped file must be in the manifest list and vice versa, so none ships unchecksummed.
[[ $(cd "$bundle" && LC_ALL=C ls -A | LC_ALL=C sort) == "$(printf '%s\n' "${bundle_files[@]}" | LC_ALL=C sort)" ]] \
  || fail 'Bundle contents differ from the manifest files list.'
(cd "$bundle" && sha256sum -- "${bundle_files[@]}" > SHA256SUMS)
tar -czf "$staging/$filename" -C "$bundle" .
# The signed checksum binds the precise versioned archive name to its digest.
(cd "$staging" && sha256sum -- "$filename" > "$filename.sha256")
if ! "$testing"; then
  # Keep the key outside the build context and output. OpenSSL prompts on the
  # terminal if the key is encrypted.
  openssl dgst -sha256 -sign /dev/fd/3 -out "$staging/$filename.sha256.sig" "$staging/$filename.sha256" 3< "$signing_key" \
    || fail 'Release checksum signing failed.'
  # Recheck after the build and any signing prompt.
  checkout_state=$(git status --porcelain --untracked-files=all) || fail 'Cannot re-check checkout cleanliness.'
  [[ $(git rev-parse HEAD) == "$revision" && $(git rev-parse "refs/tags/$label^{commit}") == "$revision" \
    && -z $checkout_state ]] || fail 'Checkout or tag changed during the release build.'
fi
# Link the archive last, once all required sidecars are present. Track only
# the links created by this run so a failed attempt cannot remove older output.
sidecars=("$filename.sha256")
if ! "$testing"; then sidecars+=("$filename.sha256.sig"); fi
linked=()
for asset in "${sidecars[@]}" "$filename"; do
  if ! ln -T -- "$staging/$asset" "$out/$asset"; then
    for published in "${linked[@]}"; do rm -f -- "$published"; done
    fail "Cannot publish $out/$asset; links from this run were withdrawn."
  fi
  linked+=("$out/$asset")
done
printf 'Bundle: %s\nChecksum file: %s.sha256\nBytes: %s\nRevision: %s\n' "$out/$filename" "$out/$filename" "$(stat -c %s "$out/$filename")" "$revision"
if "$testing"; then
  printf 'NOT A RELEASE: testing override; sourceDirty=%s\n' "$dirty"
else
  printf 'Signature file: %s.sha256.sig\n' "$out/$filename"
fi
if "$keep_images"; then printf 'Kept images: %s\n' "${images[*]}"; else printf '%s\n' "This run's images are removed from the local Docker store on exit (--keep-images keeps them)."; fi
