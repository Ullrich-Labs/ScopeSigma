# ADR-035 — Explicit request Host validation

**Status:** Accepted by the owner on 2026-10-17 (D-068). Prepared as the ULL-14
candidate on 2026-10-04; adopted with the variable renamed to
`SCOPEDELTA_ALLOWED_HOSTS`. Not release acceptance.

## Evidence and scope

The BP1 candidate returned HTTP 200 to container-local GET `/api/projects` with
`Host: foreign.invalid`, matching Origin and `Sec-Fetch-Site: same-origin`. The live
instance is now reached through Caddy at `scopedelta.example.internal` on the trusted LAN
(D-079 / ADR-039), so an explicit Host boundary is required before broader use.
Host validation is separate from V0's LOCAL_UNVERIFIED attribution; it is not
authentication, authorization or CORS.

## Decision

- One Next.js `src/proxy.ts` check runs before all application routes, methods and
  assets, with no path or method exclusions. Next's built-in slash-normalizing redirects
  (repeated or trailing slashes) run before the proxy for any Host; they return only a
  relative `Location` and no application data.
- Compare the actual Host header with operator-configured exact hostnames. No fallback
  to the request URL, Origin, Forwarded or X-Forwarded-Host. Missing, malformed or
  unapproved Host returns 403 with a no-store, non-reflective error.
- Accept ASCII DNS names or bracketed IPv6 literals, case-insensitively, with an
  optional port 1–65535. No wildcard, implicit subdomain, trailing-dot or alternative
  IPv4 alias normalization. Host approval does not approve an Origin or bypass write checks.
- `SCOPEDELTA_ALLOWED_HOSTS` is the complete comma-separated allowlist. Absent native
  configuration defaults to `localhost,127.0.0.1,[::1]`; Compose adds `app`. Empty or
  malformed configuration returns 503 and never allows all hosts.
- The Dell deployment sets `localhost,127.0.0.1,[::1],scopedelta.example.internal` (`app` is only
  the development Compose name). Caddy preserves the original Host. Forwarding headers
  never approve a Host. Next derives the request protocol from `X-Forwarded-Proto`, which
  the existing write and backup Origin checks compare; Caddy sets it to `https`. A client
  forging it gains nothing it could not already gain by forging Origin outside a browser.
- Existing baseline/editing Origin, Fetch-Site and JSON checks are unchanged.
- Download backup (amends ADR-033's localhost-only rule, owner-confirmed 2026-10-17): the
  backup route requires a present Host on the same exact allowlist instead of loopback
  names only, so a trusted-LAN browser can save a backup to its own device. Its Origin,
  Fetch-Site, JSON, body-size, single-capture and sanitized-failure guards are unchanged.
  The exact Host allowlist is what defeats DNS rebinding, the reason for the earlier rule.
- Accepted residual risk (owner decision): any client on the trusted LAN, browser or
  script, can request a complete database dump without a credential, as it can already
  read and write all projects. Only network admission (Caddy trusted subnet) limits this
  until authentication exists.

No migration, role change, new dependency or calculation change.

## Verification

Lint, typecheck, the offline host-validation suite, the full `pnpm test`, build and
Playwright on disposable PostgreSQL. After deployment (probe set amended by D-117: a foreign name expects 403 only on `127.0.0.1:3000`): approved/foreign Host probes
through loopback and Caddy, plus one same-origin `https://scopedelta.example.internal` write-path
request and one backup request through Caddy, proving the HTTPS Origin path end to end. Static or offline success does not prove the external
network boundary.

## Note (2026-11-01): behaviour behind Caddy

Verified read-only (caddy-host-check); no
decision changed by the investigation itself. D-117 later adopted its deploy probe.

- **Routing.** Caddy selects the site by the effective request host, not by SNI. The effective
  host is the Host header, or the absolute-form target or HTTP/2 `:authority` that overrides it.
  - Caddy forwards that host unchanged to `127.0.0.1:3000`, and only when its name is
    `scopedelta.example.internal`.
  - It replaces client-sent `X-Forwarded-Host` and `X-Forwarded-Proto` headers.
- **Foreign hosts.** A foreign effective host matches no site. Caddy answers with its own empty
  HTTP 200 (`Server: Caddy`, 0 bytes, no `Via`) and never forwards the request.
  - The app's 403 for a foreign name is therefore observable only on `127.0.0.1:3000`.
  - The gate is also reachable through Caddy with a routed but disallowed host such as
    `scopedelta.example.internal:0`, which gets 403 `HOST_REJECTED`.
  - A Caddy foreign-Host probe that expects 403 is wrong, as in T2 on 2026-10-31.
  - The post-deploy probe set is D-117 (owner-approved 2026-11-01), in
    [11_OPERATIONS_BACKUP_AND_SECURITY.md](../11_OPERATIONS_BACKUP_AND_SECURITY.md#post-deploy-host-probes-d-117).
- **Verdict.** No bypass exists, and the F-20 residual risk is unchanged.
- **Limitation of "relative `Location` only".** On `127.0.0.1:3000`, an absolute-form request
  target gets Next's pre-proxy 308 with an absolute `Location` taken from the target, for any
  Host.
  - It carries no data, browsers cannot send it, and Caddy never forwards it.

Before running examples, replace angle-bracket placeholders with the installation values
kept in the private site record (available to the operator).
