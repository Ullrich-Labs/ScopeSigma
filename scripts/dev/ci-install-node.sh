#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
version=$(<"$root/.node-version")
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
case "$(uname -s)/$(uname -m)" in
  Linux/x86_64) arch=x64 ;;
  Linux/aarch64) arch=arm64 ;;
  *) echo 'Expected a native linux/amd64 or linux/arm64 runner' >&2; exit 1 ;;
esac

archive="node-v$version-linux-$arch.tar.xz"
install=$(mktemp -d "${RUNNER_TEMP:?}/ci-node.XXXXXX")
download=$(mktemp -d "${RUNNER_TEMP:?}/ci-node-download.XXXXXX")
trap 'rm -rf -- "$download"' EXIT

cd -- "$download"
curl --fail --silent --show-error --location --proto '=https' \
  "https://nodejs.org/dist/v$version/$archive" -o "$archive"
sha256sum --strict --ignore-missing --check "$root/config/ci-node-sha256.txt"
tar -xJf "$archive" -C "$install" --strip-components=1 --no-same-owner
test "$("$install/bin/node" --version)" = "v$version"
printf '%s\n' "$install/bin" >> "${GITHUB_PATH:?}"
