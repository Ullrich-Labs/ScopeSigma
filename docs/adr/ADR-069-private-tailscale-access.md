# ADR-069 — Private Tailscale access to the Dell runtime

Status: Accepted by the owner on 2026-11-04. Decision: D-129. Amends the
trusted-LAN-only access boundary in D-079 / ADR-039.

## Decision

The owner installed Tailscale on `production-host`, configured Tailscale Serve, and
explicitly approved the proposed hostname allowlist change in this task.

- Permit private HTTPS access at `https://host.example-tailnet.ts.net` through
  Tailscale Serve, forwarding to the existing `http://127.0.0.1:3000` runtime.
- Append only `host.example-tailnet.ts.net` to the live
  `SCOPEDELTA_ALLOWED_HOSTS`, preserving all existing entries. Keep exact Host
  validation, Origin validation and browser-local attribution unchanged.
- Tailscale access rules control admission to this endpoint. Anyone admitted has
  the same application access as a trusted LAN client, including all-project
  reads, attributed writes and backup downloads. This adds no application login
  or project authorization and does not establish authenticated attribution.
- Keep the existing LAN Caddy route and loopback application binding. No Funnel,
  public internet endpoint, database publication, pilot start or V0 release is
  approved by this decision. Future admission changes remain owner-controlled.

## Operations and verification

This is an operator configuration change on the existing recorded, clean release;
no application image rebuild, source metadata change or migration is needed.
Before recreation, hold the deployment lock, run D-116, record the current image,
PostgreSQL start time and project counters, and take a verified local backup.
Privately back up `.env`, append the hostname, rerun D-116, and recreate only
`pilot` with `--no-deps --no-build --pull never`.

Verify loopback health, the private HTTPS health endpoint and project page/assets,
the existing LAN route, D-117 Host rejection probes, an invalid write that stops
before actor/database writes, unchanged project counters and unchanged PostgreSQL
identity/start time. Never use a successful live write merely to test the proxy.
If acceptance fails, restore the previous private `.env` and recreate only `pilot`
on the same image, then rerun the existing-route and Host probes.

Record evidence and any client-device limitation in the task handoff. Host-side
HTTPS checks do not prove a separate device's tailnet policy, DNS or connectivity.

Before running examples, replace angle-bracket placeholders with the installation values
kept in the private site record (available to the operator).
