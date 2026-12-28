# shellcheck shell=bash
# Shared host-side guard. Source from Bash; never source site configuration.
# The marker belongs to the working tree, not the shared Git directory/config.
# BSD realpath lacks -m. The Python fallback also resolves missing descendants.
scopesigma_realpath() {
  if realpath -m -- / >/dev/null 2>&1; then
    realpath -m -- "$1"
  else
    local resolved
    resolved=$(python3 -I -c 'from pathlib import Path; import sys; print(Path(sys.argv[1]).resolve())' "$1") || return
    if [[ -n "${MSYSTEM:-}" ]]; then cygpath -u "$resolved"; else printf '%s\n' "$resolved"; fi
  fi
}
scopesigma_served_paths=()
# The pre-v0.4.0 override name must not silently drop the extra guard.
[[ -z "${SCOPEDELTA_SERVED_CHECKOUTS:-}" || -n "${SCOPESIGMA_SERVED_CHECKOUTS:-}" ]] || {
  printf '%s\n' 'Error: SCOPEDELTA_SERVED_CHECKOUTS was renamed in v0.4.0; export the same value as SCOPESIGMA_SERVED_CHECKOUTS.' >&2
  exit 1
}
[[ "${SCOPESIGMA_SERVED_CHECKOUTS:-}" != *$'\n'* && "${SCOPESIGMA_SERVED_CHECKOUTS:-}" != *$'\r'* ]] || {
  printf '%s\n' 'Error: SCOPESIGMA_SERVED_CHECKOUTS requires colon-separated absolute paths.' >&2
  exit 1
}
IFS=: read -r -a scopesigma_served_entries <<< "${SCOPESIGMA_SERVED_CHECKOUTS:-}"
# Bash 3.2 with nounset treats an empty array as unset.
for scopesigma_served_entry in ${scopesigma_served_entries[@]+"${scopesigma_served_entries[@]}"}; do
  [[ -n "$scopesigma_served_entry" ]] || continue
  [[ "$scopesigma_served_entry" == /* ]] || {
    printf '%s\n' 'Error: SCOPESIGMA_SERVED_CHECKOUTS requires colon-separated absolute paths.' >&2
    exit 1
  }
  scopesigma_served_path=$(scopesigma_realpath "$scopesigma_served_entry") || exit 1
  scopesigma_served_paths+=("$scopesigma_served_path")
done
unset scopesigma_served_entries scopesigma_served_entry scopesigma_served_path

# Also protect descendants (e.g. a restore-copy medium inside the served tree).
# A dangling marker symlink still protects the tree. Contents are never read.
is_served_checkout() {
  local candidate probe served marker
  candidate=$(scopesigma_realpath "$1") || return 0
  for served in ${scopesigma_served_paths[@]+"${scopesigma_served_paths[@]}"}; do
    [[ "$served" == / || "$candidate" == "$served" || "$candidate" == "$served/"* ]] && return 0
  done
  probe=$candidate
  while :; do
    for marker in .scopesigma-served-checkout .scopedelta-served-checkout; do
      [[ ! -e "$probe/$marker" && ! -L "$probe/$marker" ]] || return 0
    done
    [[ "$probe" != / ]] || break
    probe=${probe%/*}
    [[ -n "$probe" ]] || probe=/
  done
  return 1
}
