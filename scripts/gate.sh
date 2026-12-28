#!/usr/bin/env bash
# Compatibility entry point for the tiered verification gate.
set -eu
if ! node_bin=$(type -P node); then
  node_bin="${HOME:-}/.local/bin/node"
  if [[ -z "${HOME:-}" || ! -f "$node_bin" || ! -x "$node_bin" ]]; then
    printf 'Node.js is required to run the gate. Put node on PATH or install it at $HOME/.local/bin/node.\n' >&2
    exit 1
  fi
  # Host helpers such as quality-cache.sh also invoke Node by name.
  export PATH="${node_bin%/*}${PATH:+:$PATH}"
fi
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
exec "$node_bin" "$root/scripts/dev/gate.mjs" "$@"
