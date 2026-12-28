# ADR-119 — Company logo and whole hours on the customer report

- Status: Accepted for implementation in #1058, 2026-12-10 (D-225).
- Scope: the customer baseline report, its Excel download and the installation Admin page.

The report displays whole hours rounded half away from zero. Totals and changes
are computed from exact values. Small nonzero changes that round to zero remain
distinguishable on the page and in print. Excel stores the original numeric
values and formats them as whole hours. Excel arithmetic is subject to its
native numeric precision.

Store one installation logo in PostgreSQL for the report page and print/PDF. Use the same installation audit
pattern as the super-admin purge log: an immutable record carries the actor ID,
display name at the time, assurance and timestamp. The current logo is the latest
record in a strictly increasing revision order. Serialize writers with a
transaction-scoped advisory lock. Upload and replacement append image revisions.
Removal appends a revision without an image and keeps every earlier revision,
consistent with the no-hard-deletion invariant. Concurrent changes are applied
in commit order. Removing an already absent logo is idempotent.

Require a System admin grant in signed-in mode, or a valid super-admin session
and explicit browser actor in local mode. Authorize report image reads through
the existing project read policy. Accept only bounded PNG and JPEG uploads
identified by their bytes, decode them with a pixel limit, and write raster-only
output with private, no-store image responses.

Migration 0038 adds the revision table. Full database backups preserve the
current logo and revision history. Project transfer, refresh and copy contain no
installation logo data.
