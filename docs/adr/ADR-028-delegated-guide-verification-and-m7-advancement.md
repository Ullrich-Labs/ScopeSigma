# ADR-028 — Delegated guide verification and conditional M7 advancement

**Status:** Authorized by the user on 2026-10-03; execution results recorded separately.

## User instruction

The user asked: “Are you able to verify the user test guide yourself, so that you
can test it automatically and then proceed with next steps?”

This delegates execution of the M6 guide and authorizes continuing to M7 after its
checks pass. It supersedes the requirement to wait for the user to personally run
those same scripted checks. It does not constitute a claim that the user already
performed them, approve a failed check, or grant final V0 release acceptance.

## Decision

Execute all fourteen guide steps through the browser, with the same visible
controls, expected values and conflict paths, on separate synthetic practice
projects in an isolated verification database. Preserve the user's live DEMO-EDIT
practice project and the source-review project. Store a numbered result for each
step, screenshots and actual run evidence. Correct guide discrepancies and product
defects found within this workflow, then rerun the affected checks.

Record passing evidence as **delegated automated workflow verification**, not
personal human usability sign-off. On pass, proceed with Prompt 07's bounded
hardening, backup/restore, reports, measurements, runbook and acceptance matrix.
No deferred product features or calculator changes are authorized.

## Evidence limits

Automated execution can verify the prescribed interactions, persistence, exact
values, keyboard/focus behavior and responsive layout. It cannot establish the
user's subjective usability judgment, a sponsor's pilot-value decision, an untested
operating system, or parity against an unavailable original source.

Keep original non-censored reference validation, macOS host proof, operating-owner
decisions and any final release approvals explicit. Never mark an unavailable
check as passed. Perform recovery drills in a fresh target without overwriting or
deleting an existing database. Confidential backups/reports remain ignored by Git.

## Impact

This changes verification delegation and sequencing only. The guide test needs no
database migration. M7 implementation must still follow the existing authority,
transaction, immutability and local security boundaries, and record any further
material departures before coding them.
