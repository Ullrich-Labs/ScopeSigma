#!/usr/bin/env bash
# Container disruption is deliberately limited to this assigned task project.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
exec python3 -E scripts/dev/resilience-drill.py "$@"
