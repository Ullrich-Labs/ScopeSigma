# ADR-044 — Required named local identity

**Status:** Accepted by the owner on 2026-10-31 (D-097). Amends AGENTS.md invariant
22, ADR-040 and decisions requiring visible LOCAL_UNVERIFIED labels. Amended 2026-11-05 by D-137 / [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md) (see the amendment at the end).

## Context

The owner is currently the only person with access. Review finding F-4 shows that a
browser without a name silently uses the server actor, creating misleading immutable
attribution. A local name is still an attribution aid, not authentication.

## Decision

- Entering Edit mode requires a browser-local profile with a trimmed display name
  (1–80 characters, existing control/format-character restrictions). Offer the profile
  form when needed and keep it editable from Your name.
- Email (basic format validation) and initials are optional browser-local display
  fields. They are not sent to the server or stored in the database.
- Every HTTP write requires explicit valid actor key/name headers. Missing, blank,
  partial or invalid attribution returns HTTP 400 with a useful message before any
  write; there is no HTTP server-default fallback. CLI project creation and legacy import also require explicit valid
  `LOCAL_ACTOR_ID` and `LOCAL_ACTOR_NAME`; missing, blank or invalid inputs exit
  non-zero before file/database access, with no default actor.
- A changed display name gets a new browser key, preserving earlier history.
- Remove visible LOCAL_UNVERIFIED / unverified-local labels from the UI, help and tour.
  Use plain wording such as Editing as <name>; never claim authentication or use
  logged-in, signed-in, verified or account wording.
- Keep stored identity assurance unchanged. No schema migration or history rewrite.

## Consequences

A fresh browser must supply a name before editing. Anyone with application access can
still claim any name; this adds no permissions. Browser storage can be cleared or
unavailable; a profile must then be entered again. Default actor environment variables
are removed from HTTP/Compose configuration; existing CLI-only environment arguments
remain documented and required for project creation and import.

## Amendment 2026-11-05 — D-137 / ADR-075

**Your name** opens from the avatar menu in the app bar instead of a header control. The profile dialog, its validation, the Edit-entry requirement and all attribution rules are unchanged; the dialog stays a modal. See [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md); the text above is kept as the historical record.
