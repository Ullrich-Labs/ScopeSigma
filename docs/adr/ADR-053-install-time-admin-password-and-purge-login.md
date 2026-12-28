# ADR-053 — Install-time admin password and dedicated purge login

Status: Accepted 2026-10-31 for owner-approved D-107. M7 maintenance. Amends
[ADR-049](ADR-049-hidden-projects-and-super-admin-project-purge.md) decision B1 (capability
gate) and the token check in B3. Decision A (hidden projects) and the rest of B2–B6 (hidden +
exact code + verified backup first + one bounded `SECURITY DEFINER` function + immutable purge
log) are unchanged. Dual parallel design review: claude-opus-5-5 (requested xhigh) and
gpt-6-astra high (Fast), both PROCEED WITH CHANGES, all changes applied. Full design, review
comparison and resolutions R1–R9:
admin-password-design.md.

## Context

ADR-049 enabled super admin with a token that the owner generates with a terminal command
using the owner database role; the database stores its SHA-256 and the purge function checks
it. On 2026-10-31 the owner stated that ScopeDelta will be deployed on other hosts and may be
self-hosted by others, and that this approach does not fit. The owner chose an install-time
admin password over user accounts (F-008, after V0) and CLI-only removal, and approved
dropping the empty `admin_settings` table.

## Decision

1. **Configuration.** The installer or operator sets `SCOPEDELTA_ADMIN_PASSWORD_HASH`
   (format `scrypt-v1:17:8:1:<salt>:<key>`, no `$`) for the runtime, created by
   `docker compose --profile tools run --rm --no-deps operations pnpm admin:password hash`
   (15–256 characters, NFC). Unset: disabled. Malformed: disabled, fail closed, value never
   logged. Changes take effect when the container is recreated.
2. **Login.** `POST /api/admin/session` with the password in a size-limited JSON body;
   serialized scrypt verification with a bounded queue; the existing global failure limiter
   applies to logins only. Success returns a random session token kept in page memory and
   sent as `Authorization: Bearer`; the server holds only its SHA-256 in process memory (15
   min idle, 60 min absolute, 16 sessions, revoked on Leave and on restart).
3. **Dedicated purge login.** A provisioned login role (default `scopedelta_purge`) with no
   privileges except CONNECT, USAGE on `public` and EXECUTE on the purge function is the only
   role that can call it. The application role loses EXECUTE. Only the runtime receives
   `PURGE_DATABASE_URL`. This replaces the in-function token check as the database-level
   control against SQL injection through, or leaks of, the application credential.
4. **Migration 0014** drops the 11-argument `admin_purge_project`, creates the 10-argument
   version without the token argument and `admin_settings` check, revokes PUBLIC, and drops
   the empty `admin_settings` table (approved by the owner). Restore targets deny PUBLIC
   CONNECT and default function EXECUTE before `pg_restore`.
5. **Backups** no longer contain an admin secret. Recovery handles pre-0013, 0013 and 0014
   schemas.

## Consequences

- Works on any host with the repository's Compose files; handover means the new operator sets
  a new hash and recreates the runtime container. No owner database role is needed for it.
- Still a shared secret, not authentication or named-user authorization; F-008 replaces it.
- Residual risk: code execution inside the runtime process holds the session store and both
  database credentials; this matches ADR-049, where the page relayed the token. The hash is
  offline-guessable material visible in `docker inspect`; it is treated as confidential.
- An image rollback to any pre-0014 image is not possible after 0014 (exact table check);
  rollback needs a restore of the pre-deploy backup (owner approval).
- `pnpm admin:token` is removed from 0014 images; recovery of a 0013 schema with 0013 images
  still uses that image's `admin:token clear`.
