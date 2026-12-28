# ADR-040 — Per-browser local attribution

**Status:** Accepted by the owner on 2026-10-17 (D-082). Implements ADR-004's
"configured/browser-local name"; attribution remains LOCAL_UNVERIFIED.

**Amended by D-097 / [ADR-044](ADR-044-required-named-local-identity.md) (2026-10-31):**
a named browser-local profile is required before Edit, every HTTP write rejects missing
or invalid actor headers, and the server fallback and visible assurance labels below
are superseded. Optional email/initials remain browser-local; stored assurance and
historical attribution are unchanged.

## Evidence

Every live write was attributed to one server-wide actor from `LOCAL_ACTOR_ID` /
`LOCAL_ACTOR_NAME`, set to the placeholder `Local development actor`. The pilot plan
expects 2–3 participants on the trusted LAN and relied on a private session log.
`ensureLocalUser` keeps the first stored name for an external key, so renaming the
environment value alone does not change attribution.

## Decision

- The live server default actor uses a new key and the owner's name.
- The application shell offers a "Your name" setting stored in the browser. It is labelled
  as an unverified name used for attribution only. A new random browser key is generated
  whenever the name changes, so earlier history keeps the name it was recorded with.
- Browser writes send `X-ScopeDelta-Actor-Key` (UUID) and `X-ScopeDelta-Actor-Name`.
  The server validates both (UUID; 1–80 characters, no control characters), records the
  user as `browser:<key>` with LOCAL_UNVERIFIED assurance, and falls back to the server
  default when neither header is present. A partial or invalid pair returns 400 without
  writing.
- These headers grant no permission. Entra remains post-V0 scope.

## Consequences

History distinguishes participants who set their names; anyone on the trusted LAN can still
claim any name. No schema, migration or history rewrite.
