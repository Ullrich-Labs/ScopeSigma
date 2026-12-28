# ADR-091 — Report a bug opens a prefilled GitHub new-issue link

**Status:** Accepted by the owner on 2026-11-15 (D-170, ticket
#206). **Supersedes** the server-side filing
mechanism of D-151 and [ADR-084](ADR-084-header-bug-report-to-issue-tracker.md) (decisions 3–9 are withdrawn;
decision 1 is replaced below; the header position, icon and accessible name stay). **Amends**
[ADR-087](ADR-087-diagnosis-log-and-page.md) decision 9 and D-165 where they describe the **Attach diagnosis log**
checkbox: it is replaced by a download of the existing `.jsonl` export from the bug-report dialog.

## Context

D-151 filed issues from the server with one installation token, so every report appeared on GitHub as filed by the
token owner. On 2026-11-15 the owner decided that issues must never appear as filed by the owner: users report bugs
on GitHub with their own account, as on any other GitHub repository. Owner answers recorded on #206: a prefilled
new-issue link; remove the server-side filing and the token configuration; replace #113's **Attach diagnosis log**
with a download plus a hint; the link target is configurable with a default.

## Decision

1. **Header button and dialog (UI design, D-136).** The "Report a bug" icon button (Lucide `Bug`, accessible name
   and tooltip "Report a bug", directly before Help) opens a short modal dialog. The dialog is kept, not replaced by a
   direct link, because the reporter must see what the issue text will contain before leaving the application and the
   optional diagnosis download needs a place in the flow. It contains:
   - one sentence: the report is written on GitHub with the reporter's own GitHub account, and nothing is sent from
     the application;
   - **Added to the issue text:** app version and revision, current view (tab name), browser family and major
     version, window size; then "No project data, project codes, work-package content or profile name. You can edit
     everything on GitHub before you submit.";
   - **Diagnosis log (optional):** a **Download diagnosis log (.txt)** button with the hint "Attach the downloaded .txt file to
     your GitHub issue if you like." and one line on what the file holds;
   - footer: **Cancel** (becomes **Close** after the link was used) and the primary **Open GitHub** action, a real
     link (`<a target="_blank" rel="noopener noreferrer">`) whose accessible name says it opens in a new tab.
   No field is typed in the application; there is no inert control.
2. **Prefilled URL.** The browser builds the link from the configured base URL by setting the query parameter
   `body`; `title` is left to the reporter (GitHub focuses it). The body is a Markdown template with the sections
   "What happened" and "What did you expect" (empty, with a short HTML comment hint) and an "Environment" list of
   the items in decision 1. It never contains project data, a project id, the profile name or an IP address.
   Labels are not passed through the URL (GitHub ignores them for users without triage rights); triage labels the
   issue. The whole URL is kept at or below 2,000 characters: when it would be longer, environment lines are dropped
   from the end, then the hint comments; the reporter has typed nothing that could be cut.
3. **Configuration.** `SCOPEDELTA_BUG_REPORT_URL`, default `https://github.com/Ullrich-Labs/ScopeSigma/issues/new`
   when unset or empty. It must be an absolute `https://` URL without user information or fragment and at most 500
   characters; otherwise the server logs one warning (`bug.report_configuration_invalid`, never the value) and
   renders no button. The URL is not a secret: the server passes it to the page, which renders the button only when
   it is present. `SCOPEDELTA_BUG_REPORT_PROVIDER`, `_REPOSITORY`, `_TOKEN` and `_SHOW_LINK` are removed from
   Compose files, the installer template and the documentation; when the server process still sees any of them it
   logs one warning per process naming the variables, never their values (`bug.report_configuration_deprecated`).
4. **Removed.** `POST /api/bug-reports` (now 404), the issue builder, the GitHub REST tracker client, the
   in-memory report rate limiter, the server-side diagnosis extract, the token configuration, the loopback fake
   tracker and their tests. The server makes no outbound call to `api.github.com`; the CSP is unchanged
   (`connect-src 'self'`).
5. **Diagnosis download.** **Download diagnosis log (.txt)** calls the existing `GET /api/diagnostics/export`
   (ADR-087 decision 9) for the last 30 minutes, all levels and both sources, and saves the file with the server's
   file name. It is the same open, read-only export as on the Diagnosis page, so it holds action names, project ids,
   profile names and error codes of everyone active in that window, never field values; the dialog says so.
6. **Diagnosis action.** The client action `bug.report_submitted` is renamed `bug.report_link_opened` (info), recorded
   when **Open GitHub** is activated; the server action `bug.report_sent` is removed. The download records the
   existing `export.downloaded`. Rows of the old names already stored age out under the 7-day retention.

## Consequences

- Reports appear on GitHub under the reporter's own account. Reporting now **requires a GitHub account**; testers
  without one pass the problem on in another way (the dialog says that an account is needed).
- The application no longer sends report text or diagnosis entries to github.com. The reporter's browser opens
  github.com; what leaves the installation is only what the reporter chooses to submit there, including an attached
  diagnosis file.
- No token exists any more, so there is nothing to rotate or leak. Operators remove any old `SCOPEDELTA_BUG_REPORT_*`
  values from private environment files (docs/11); Compose no longer passes them, so they never reach the container.
- A restricted network that cannot reach github.com still shows the button; the new tab then fails in the browser,
  which the reporter sees directly. An installation that wants another tracker sets `SCOPEDELTA_BUG_REPORT_URL` to
  any `https://` new-issue URL that accepts a `body` query parameter.
- No migration, no project write and no change to invariants; D-096 is amended for this change only.
