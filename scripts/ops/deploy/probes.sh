#!/usr/bin/env bash
# shellcheck disable=SC2015,SC2086 # verbatim D-117 docs snippet (A && B || C is intended: any false part fails)
# D-117 post-deploy Host probes (docs/11 "Post-deploy Host probes"). Read-only; run on the Dell host.
# The site file supplies the host, port and runtime URL.
# Prints PROBE OK (exit 0) or the first PROBE FAIL (exit 1).
set -uo pipefail
DEPLOY_LIB_DIR=$(cd "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/ops/deploy/lib.sh
source "$DEPLOY_LIB_DIR/lib.sh"
load_site "$(site_file)"
enter_served_checkout
(
  H=$SITE_HOST; A=$SITE_APP_URL; M=${DEPLOY_CURL_MAX_TIME:-30}   # per-request limit (#219: rollbacks run these too)
  R=(--resolve "$H:$DEPLOY_PROXY_PORT:127.0.0.1")
  U="https://$H"
  if [[ $DEPLOY_PROXY_PORT != 443 ]]; then
    U+=":$DEPLOY_PROXY_PORT"
  fi
  U+=/api/health
  fail() { echo "PROBE FAIL $*"; exit 1; }
  # a) App gate on the runtime port: 403 with HOST_REJECTED.
  out=$(curl -sS --max-time "$M" "${DEPLOY_DIRECT_CURL_ARGS[@]}" -w '\n%{http_code}' -H 'Host: evil.example' "$A/api/health") || fail "a transport"
  [ "${out##*$'\n'}" = 403 ] && grep -q HOST_REJECTED <<<"$out" || fail 'a: expected 403 HOST_REJECTED'
  # b) Foreign Host through Caddy never reaches the app: Caddy's own empty 200
  #    (Server: Caddy, no Via, no JSON, 0 bytes), or 421 "Unknown site." if a Caddy catch-all is applied.
  hdr=$(curl -sSk --max-time "$M" "${R[@]}" "${DEPLOY_DIRECT_CURL_ARGS[@]}" -H 'Host: evil.example' -D - -o /dev/null -w 'size=%{size_download}\n' "$U") || fail "b transport"
  grep -qi '^via:' <<<"$hdr" && fail "b: proxied to the app"
  grep -qi '^content-type: application/json' <<<"$hdr" && fail "b: JSON body"
  grep -qE '^HTTP/[0-9.]+ (200|421)' <<<"$hdr" && grep -qi '^server: caddy' <<<"$hdr" || fail 'b: expected Caddy 200 or 421'
  grep -qE '^HTTP/[0-9.]+ 200' <<<"$hdr" && ! grep -qx 'size=0' <<<"$hdr" && fail 'b: 200 with a body'
  # c) Caddy forwards the routed host unchanged and the gate runs behind Caddy: 403 HOST_REJECTED.
  out=$(curl -sSk --max-time "$M" -w '\n%{http_code}' "${R[@]}" "${DEPLOY_DIRECT_CURL_ARGS[@]}" -H "Host: $H:0" "$U") || fail "c transport"
  [ "${out##*$'\n'}" = 403 ] && grep -q HOST_REJECTED <<<"$out" || fail 'c: expected 403 HOST_REJECTED'
  mode=$(read_env_mode .env) || fail 'could not read sign-in mode'
  if [[ $mode == entra ]]; then
    deploy_check caddy-signed-out || fail 'd: Caddy signed-out refusal'
  fi
  echo 'PROBE OK'
)
