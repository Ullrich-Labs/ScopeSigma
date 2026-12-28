#!/usr/bin/env bash
# Run from the repository root. Nightly and deploy share the lookup and write.
upsert_gate_issue() (
  local label=$1 title=$2 body=$3 seconds=${4:-30} existing
  # Serialize reporting from the same checkout without writing to the worktree.
  exec 7< .
  flock -w "$seconds" 7 || {
    printf '%s report lock unavailable. Report kept: %s\n' "$label" "$body" >&2
    return 1
  }
  local gh_command=(timeout --kill-after=5s "${seconds}s" gh)
  # A failed lookup must never fall through to creating an issue.
  existing=$("${gh_command[@]}" issue list --label "$label" --state open --json number --jq '.[0].number // empty') || {
    printf '%s issue lookup failed, not reported. Report kept: %s\n' "$label" "$body" >&2
    return 1
  }
  if [[ -z "$existing" ]]; then
    "${gh_command[@]}" issue create --label "$label" --title "$title" --body-file "$body"
  elif [[ "$existing" =~ ^[1-9][0-9]*$ ]]; then
    "${gh_command[@]}" issue comment "$existing" --body-file "$body"
  else
    printf '%s issue lookup returned an invalid number. Report kept: %s\n' "$label" "$body" >&2
    return 1
  fi
)
