#!/usr/bin/env bash
# The only supported way to run pnpm load:test: proves the isolated task target first.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
exec python3 -I scripts/dev/load-test.py "$@"
