#!/usr/bin/env bash
# Dependency image cache; invoke while holding this device's gate lock.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
# Match the existing sha256sum-of-sha256sum format to reuse its tags.
inputs=(Dockerfile package.json pnpm-lock.yaml pnpm-workspace.yaml .dockerignore)
key=$(node --input-type=module -e '
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
process.stdout.write(sha(process.argv.slice(1).map(file => sha(readFileSync(file)) + "  " + file + "\n").join("")));
' "${inputs[@]}")
if [[ "${1:-}" == --key ]]; then printf '%s\n' "$key"; exit; fi
[[ $# == 0 ]] || exit 2
tag="scopesigma-gate-quality-deps:$key"
if ! docker image inspect "$tag" >/dev/null 2>&1; then
  docker build --target quality-dependencies --tag "$tag" . >&2
fi
# Tagged images survive builder prune and task-specific image cleanup.
tags=$(docker image ls scopesigma-gate-quality-deps --format '{{.CreatedAt}} {{.Repository}}:{{.Tag}}' | sort -r | awk 'NR > 3 {print $NF}')
while IFS= read -r old; do
  [[ -z "$old" || "$old" == "$tag" ]] || docker image rm "$old" >&2
done <<< "$tags"
printf '%s\n' "$tag"
