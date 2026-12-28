# ADR-084 — Header "Report a bug" button that files an issue in the tracker

**Status:** Accepted by the owner on 2026-11-10 (D-151) for header bug reporting. The
owner approved: report content without project data or screenshots; GitHub issues now with the
labels `bug` and `needs-triage`, switchable to GitLab by configuration after the repository move; one
token limited to issues write on this repository; the server creates the issue so testers need no
tracker account. Amends the D-096 pilot-first scope freeze for this feature only. Ticket #4, bundle B
(D-147 / [ADR-081](ADR-081-pull-requests-review-agent-merge-and-bundles.md)).

**Amended by D-160 (2026-11-12):** the GitLab move was withdrawn; the tracker stays GitHub and no GitLab
provider is planned. Mentions of GitLab below are the context at the time of the decision.

**Amended by D-165 (2026-11-13):** decision 1 gains an opt-in **Attach diagnosis log** checkbox; when ticked, the
server appends a bounded extract of the diagnosis log (action names, project ids, profile names, error codes; no field
values) to the issue body. See [ADR-087](ADR-087-diagnosis-log-and-page.md) decision 9.

**Superseded by D-170 / [ADR-091](ADR-091-bug-report-prefilled-github-link.md) (2026-11-15):** the button now opens a prefilled
GitHub new-issue link so reports appear under the reporter's own account. Server-side filing, the route, the token, the
provider seam and the four `SCOPEDELTA_BUG_REPORT_*` variables below are removed. This ADR is kept as history.

## Context

Testers see problems while using ScopeDelta but have no direct way to report them.
Most testers have no GitHub account, and a tracker migration was considered at the time. A report
must reach the tracker without exposing a tracker credential to browsers, and must not carry project
data, which may be customer-confidential.

## Decision

1. **Header button and dialog.** A "Report a bug" icon button (Lucide `Bug`, accessible name and
   tooltip "Report a bug") sits in the app bar's right-hand group, directly before Help. It opens a
   modal dialog with Title (required, ≤ 120 characters), What happened (required, ≤ 4000) and What did
   you expect (optional, ≤ 2000). Below the fields, "Sent with your report" lists exactly what is added:
   the browser-local profile name when one is set, the app version and revision, the current view
   (tab name only), the browser (user agent) and the window size. Nothing else is attached: no project,
   project code, item, filter, screenshot or file. The control is available in Viewing and Editing; it
   is not a project write and needs no profile (invariants 21 and 22 are unaffected).
2. **Rendered only when configured.** The home page passes one boolean from the server
   (`bugReportConfiguration().enabled`); the configuration values never reach the client. Unconfigured
   means no button at all, so there is no inert control.
3. **One route.** `POST /api/bug-reports` (`src/application/bug-report-http.ts`) answers 404
   `BUG_REPORT_NOT_CONFIGURED` when disabled, then applies the same browser-origin check as the write
   routes (Origin and Fetch Metadata; the Host allowlist runs first in `src/proxy.ts`), requires
   `application/json`, reads at most 16 KiB, validates with the shared Zod schema
   (`src/contracts/bug-report.ts`, strict: unknown fields such as a project id are refused) and applies
   a global in-memory sliding-window limit (5 per minute and 30 per hour for the whole server). It
   writes nothing to the database and does not follow the project write protocol.
4. **Plain-text issue body.** The server builds the issue (`src/application/bug-report-issue.ts`). All
   user-supplied text, including the reporter name and the browser string, is placed in fenced code
   blocks whose fence is longer than any backtick run in the text, so the tracker renders no Markdown,
   HTML, mentions or references from it. The title has control characters and line breaks collapsed
   and a word joiner after every `@` and `#`, which stops mentions and issue references. The server adds
   the release label and recorded `SOURCE_REVISION` itself. The profile name is marked as typed in the
   browser and not verified.
5. **Provider seam.** `IssueTracker.createIssue({ title, body, labels }) → { number, url }`
   (`src/application/bug-report-tracker.ts`). The one implementation is GitHub REST:
   `POST https://api.github.com/repos/{owner}/{repo}/issues` with labels `bug` and `needs-triage`,
   `Authorization: Bearer <token>`, a 10 s timeout, `redirect: "manual"` (a redirect is a rejection,
   never followed) and a fixed host. A GitLab provider is added later behind the same interface and a
   new `SCOPEDELTA_BUG_REPORT_PROVIDER` value; the form and route do not change.
6. **Configuration.** `SCOPEDELTA_BUG_REPORT_PROVIDER` (`github`; unset means disabled),
   `SCOPEDELTA_BUG_REPORT_REPOSITORY` (`owner/name`, strictly validated),
   `SCOPEDELTA_BUG_REPORT_TOKEN`, optional `SCOPEDELTA_BUG_REPORT_SHOW_LINK` (`true`/`false`, default
   `false` because testers may have no tracker account). Partial or invalid configuration disables the
   feature and logs one line naming the variable, never its value (`src/config/bug-report.ts`). The
   variables pass through the `app` and `pilot` services without defaults.
7. **Token and errors.** The token is read only on the server and used only as the provider's
   Authorization header. Tracker answers are never read into errors, logged or echoed; failures map to
   client-safe codes: not configured, rate limited, tracker rejected (4xx, redirect or unexpected
   body) and tracker unreachable (5xx, timeout, network). The server log records only the kind and the
   HTTP status.
8. **Failure keeps the text.** The dialog says plainly that the report could not be sent and why, keeps
   the typed text (also across closing and reopening, until a report is sent) and offers "Copy report"
   and an explicit "Send again". Nothing is retried silently. On success it shows the issue number, and
   a link only when the server returns one, which it does only with `SHOW_LINK=true`.
9. **Browser verification without the real tracker.** `SCOPEDELTA_BUG_REPORT_TEST_API_ORIGIN` replaces
   the GitHub origin only when `PLAYWRIGHT_TEST=1` and the value is `http://127.0.0.1:<port>`; anywhere
   else it disables the feature with a log line. `tests/e2e/bug-report.spec.ts` starts its own standalone
   server with a loopback fake tracker. No test calls the real tracker.

## Consequences

- The outbound HTTPS call from the server to `api.github.com` is an owner-approved external service.
  Report text and the listed context leave the installation network to github.com until the GitLab target
  exists. Some tester environments may not reach github.com; reports from there show the failure message
  and can be copied.
- There is no authentication: anyone who can reach the application can file reports. The global rate
  limit bounds volume; a hostile reporter can at most file rate-limited issues with arbitrary text in
  this one repository (rendered inert) or exhaust the limit and block other reporters for up to an hour.
  The token's scope ("Issues: read and write" on one repository) bounds what a leaked token could do.
- The rate limit is per server process and resets on restart.
- Relation to D-149 / [ADR-083](ADR-083-one-build-switchable-modules-and-slots.md): the feature already
  follows its rules 3 to 5 (set per instance at deploy time and read at startup, off unless configured,
  and when off no button is rendered and the route answers 404). It is a module candidate under rule 7
  (it connects to an external system); when the module mechanism is built, its switch moves into the
  instance's module list, and a partial or invalid configuration of an enabled module stops startup
  instead of disabling the button with a log line as it does now.
- Operations: token creation, scope, rotation and how to disable are in
  [docs/11](../11_OPERATIONS_BACKUP_AND_SECURITY.md#bug-report-tracker-d-151).
