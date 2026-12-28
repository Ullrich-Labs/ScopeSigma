#!/usr/bin/env bash
# Run from a trusted copy outside the downloaded bundle.
set -euo pipefail
umask 077
export LC_ALL=C
fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }

[[ $# == 3 ]] || fail 'Usage: verify-release-bundle.sh <archive-path> <publisher-public-key.pem> <trusted-sha256-fingerprint>'
archive=$1
key=$2
fingerprint=$3
name=${archive##*/}
[[ $name =~ ^scopesigma-v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?-linux-amd64\.tar\.gz$ ]] \
  || fail 'Select an exact versioned Linux release archive name.'
[[ $fingerprint =~ ^[a-f0-9]{64}$ ]] || fail 'Provide the trusted 64-character lowercase SHA-256 fingerprint.'
for asset in "$archive" "$archive.sha256" "$archive.sha256.sig"; do
  [[ -f $asset && ! -L $asset ]] || fail "Missing regular release asset: ${asset##*/}"
done
[[ -f $key && -r $key ]] || fail 'Provide a readable publisher public key file.'
for tool in openssl sha256sum cmp cp mktemp tar; do
  command -v "$tool" >/dev/null || fail "Missing verification prerequisite: $tool"
done

download_dir=$(cd -- "$(dirname -- "$archive")" && pwd -P)
stage=$(mktemp -d "$download_dir/.verify.XXXXXX")
unpacked=''
cleanup() {
  local result=$?
  rm -rf -- "$stage"
  if (( result != 0 )) && [[ -n $unpacked ]]; then rm -rf -- "$unpacked"; fi
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

# Fingerprint the same canonical public-key bytes OpenSSL will verify with.
openssl pkey -pubin -in "$key" -outform DER -out "$stage/publisher.der" \
  || fail 'Cannot read the publisher public key.'
key_sum=$(sha256sum --binary < "$stage/publisher.der")
[[ ${key_sum%% *} == "$fingerprint" ]] || fail 'Publisher key fingerprint does not match the trusted fingerprint.'

cp -- "$archive.sha256" "$stage/checksum"
cp -- "$archive.sha256.sig" "$stage/signature"
openssl dgst -sha256 -keyform DER -verify "$stage/publisher.der" -signature "$stage/signature" "$stage/checksum" >/dev/null \
  || fail 'Release checksum signature is invalid for the pinned publisher key.'

# Extract the same private copy that was hashed. Accept either sha256sum mode
# marker, while comparing the complete signed record without following its path.
cp --reflink=auto -- "$archive" "$stage/$name"
archive_sum=$(sha256sum --binary < "$stage/$name")
archive_digest=${archive_sum%% *}
printf '%s  %s\n' "$archive_digest" "$name" > "$stage/actual"
if ! cmp -s -- "$stage/actual" "$stage/checksum"; then
  printf '%s *%s\n' "$archive_digest" "$name" > "$stage/actual"
  cmp -s -- "$stage/actual" "$stage/checksum" \
    || fail 'Signed checksum does not match the selected archive name and contents.'
fi

unpacked=$(mktemp -d "$download_dir/verified.XXXXXX")
tar --extract --gzip --file "$stage/$name" --directory "$unpacked" --no-same-owner --no-same-permissions \
  || fail 'Could not unpack the verified archive.'
printf 'Verified publisher signature and archive checksum for %s.\n' "$name" >&2
printf '%s\n' "$unpacked"
