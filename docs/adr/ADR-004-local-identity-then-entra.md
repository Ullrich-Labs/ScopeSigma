# ADR-004 — Local unverified identity in V0

**Status:** Accepted

Amendment, 2026-10-17: D-082 / [ADR-040](ADR-040-per-browser-local-attribution.md) implements the
browser-local name; attribution remains LOCAL_UNVERIFIED.

Amendment, 2026-10-31: D-097 / [ADR-044](ADR-044-required-named-local-identity.md)
requires a named local profile and explicit HTTP actors; configured server defaults
and visible assurance labels are superseded. Database assurance stays unchanged.

V0 uses an `IdentityProvider` abstraction and records `actor_assurance = LOCAL_UNVERIFIED`. A configured/browser-local name is attribution only, not authentication or authorization. The application must not claim to read a remote browser user's operating-system identity.

Microsoft Entra ID is required before production authorization or trustworthy shared attribution.
