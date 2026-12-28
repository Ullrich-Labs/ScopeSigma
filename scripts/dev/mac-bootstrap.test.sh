#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd -P)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/bin"
cat > "$tmp/tool" <<'FAKE'
#!/bin/sh
case ${0##*/} in
  uname) echo Darwin ;;
  brew) echo "$*" >> "$CALLS" ;;
  docker)
    case " $* " in
      *" info "*) echo "OrbStack $MEMORY" ;;
      *" version "*) echo v2 ;;
      *) exit 1 ;;
    esac ;;
  bash) echo '5.3.0' ;;
  realpath|timeout|find) echo 'GNU tool' ;;
  python3) echo 'Python 3.13.0' ;;
  node) echo "$NODE_OUTPUT" ;;
  pnpm) echo "$PNPM_OUTPUT" ;;
  ssh) exit 1 ;;
  *) exit 0 ;;
esac
FAKE
chmod +x "$tmp/tool"
for tool in uname brew docker bash realpath timeout find flock setsid python3 git gh node pnpm ssh; do
  ln -s "$tmp/tool" "$tmp/bin/$tool"
done

export CALLS="$tmp/brew-calls" MEMORY=9663676416
export NODE_OUTPUT="v$(cat "$root/.node-version")"
export PNPM_OUTPUT=$(sed -nE 's/.*"packageManager": "pnpm@([^"]+)".*/\1/p' "$root/package.json")
export PATH="$tmp/bin:$PATH"
bootstrap() { /bin/bash "$root/scripts/dev/mac-bootstrap.sh" "$@" 2>&1; }

umask 022
output=$(bootstrap --ssh-alias example)
[[ "$output" == *'WARN'*'10 GiB'* && "$output" == *'SSH'*'example'* ]]
[[ ! -e "$CALLS" ]]

if output=$(NODE_OUTPUT=v0.0.0 PNPM_OUTPUT=0.0.0 bootstrap); then exit 1; fi
[[ "$output" == *'FAIL'*'Node'* && "$output" == *'FAIL'*'pnpm'* ]]
if output=$(umask 077; bootstrap); then exit 1; fi
[[ "$output" == *'umask 022'* ]]

bootstrap --install >/dev/null
[[ "$(cat "$CALLS")" == "bundle --no-upgrade --file=$root/Brewfile" ]]
printf 'mac-bootstrap tests passed\n'
