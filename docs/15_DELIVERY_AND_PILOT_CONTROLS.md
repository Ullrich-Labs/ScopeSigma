# 15 — Delivery and Pilot Controls

## Status and investment boundary

M0/M1/M2A/M2B/M3/M4A/M4B have recorded acceptance. The user accepted M4B on 2026-10-02
after all guided synthetic-example tests passed and authorized M5. The censored source is context; original non-censored
validation is pending and is not claimed by synthetic or censored-source checks.
On 2026-10-03 the user
reported all 15 M5 guided synthetic workflow tests passed and requested the next
steps, recorded in `reports/m5/user-acceptance.json`. The user subsequently authorized
M6 advancement under ADR-026 and explicitly approved the complete source review
package, including the root fallbacks and B01–B08 rehearsal changes. The source
review now has coherent A/B baselines, exact reconciliation for all five metrics,
and desktop/laptop demonstration evidence. It does not represent original-source
validation or issued customer changes. The user then delegated M6's fourteen guide
steps to Codex and authorized continuation after they passed (ADR-028). All steps
passed at both desktop and laptop sizes in isolated synthetic projects. This is
delegated verification, not a personal user-test declaration. M7 local technical
verification passed on 2026-10-03: all eight quality commands, 131 unit/integration
tests and 29 browser tests; a separate-instance restore matched 36 tables, seven
baselines and 25 reports; performance and live-data preservation checks passed.
See the release matrix, quality manifest,
recovery proof,
performance report and
preservation evidence.

Policy A and the requesting user's backup/recovery ownership are approved.
Independent storage is explicitly deferred under ADR-032. Final release remains
open for delivery of the updated candidate identity and owner release approval.
The browser backup workflow passed fresh verification
and is active locally; its subsequent committed delivery is recorded in the
Git handoff. The initial internal scope is Windows/Linux containers under
D-063 / ADR-031; actual Mac evidence is required before expanding support.
Earlier candidate `e539b3a` is committed and bound to its verified code/image in
`reports/m7/git-delivery-2026-10-03.json`; ADR-033 changes have separate evidence at
`a9d663c` with `sourceDirty=true`.
Original-reference
validation remains separately pending under ADR-024. Neither subjective user
acceptance nor final V0 completion is established by these technical checks.

Prepare the bounded internal pilot; launch remains subject to explicit owner
authorization. External product strategy, pricing, and retirement
of Excel require evidence beyond code and agreement between AI reviews. Record the
remaining investment cap, staff-time allocation, review date, and measurable workflow
targets before authorizing the next delivery stage. Do not invent a completion
percentage or payback from milestone count or workbook hours.

## Accountability

| Role | Accountable decision/evidence | Assignment |
|---|---|---|
| Estimator/domain owner | Source placements, formula/marker interpretation, issued totals | Named person to be recorded at M3 review |
| Technical owner | Integrity, migrations, credentials, recovery, reproducible source | Named person to be recorded before real import |
| Backup/recovery owner | Policy A checkpoints, failure review and recovery coordination | Requesting project owner, self-appointed on 2026-10-03 under ADR-032; alternate cover unassigned |
| Project lead | Gate evidence, risks, acceptance record, next milestone authorization | Named person to be recorded at M3 review |
| Controller/finance | Metric wording, measured costs/benefit, commercial claims | Named person to be recorded before pilot value review |
| Sponsor | Investment cap, continue/change/stop decision | Named person to be recorded before M4 authorization |

One person may hold several roles. These are operating responsibilities, not V0
application authorization roles. LOCAL_UNVERIFIED reviewer declarations are not
authenticated sign-off. Record acceptance in the project decision log with date,
source/commit identity, accepted limitations, and person; do not let a test mark it accepted.

## Requirement traceability

| Requirement | Implementation/backstop | Specific proving evidence | Acceptance role |
|---|---|---|---|
| Committed associations cannot change | Pending-sequence insert guards; immutable revision collections | history-integrity: six prohibited association inserts; unchanged reconstruction | Technical |
| Whole-project immutable baseline | Latest-at-snapshot validation; exact memberships; deferred seal | history-integrity: retired/stale insert, sealed phase insert, incomplete commit rejection; non-owner valid creation | Technical + domain |
| Exact issued calculation and replay | Preserved v1; maintained v2; named serialization adjustment | Independent accepted CSV components/totals, all 50 type/size cases, storage-contract fractional/override/range cases, read-only real preview | Domain |
| Managed model/lookup execution | Managed artifact checks; server-calculated estimates | Mismatched published lookup retained/rejected; unknown family rejected; consistent fabricated outputs rejected | Technical + domain |
| Coherent multi-row read | PlanningQueries at one committed sequence | Mutation between pinned scope and estimate reads; historic result equals prior result | Technical |
| Reviewed hierarchy and filters | Source-bound placement map, leaf ownership, owned C/N/T associations | Invalid/cyclic/incomplete mappings rejected; approved root-fallback source mapping committed in M5-SOURCE-REVIEW; synthetic machine/marker filters | Domain |
| Historical workbook import | Retired by ADR-089 (D-167); stored provenance retained | SQL storage fixture and application read compatibility; future MCP import is separate #152 | Domain + project lead |
| Restricted app credentials | Separate non-owner role and explicit grants | App imports/seals successfully; DDL/TRUNCATE/trigger disabling/history rewrites fail | Technical |
| Honest acceptance evidence | Computed statuses and actual command manifest | Missing, altered, blocking, and stale report cases fail; unreviewed mapping stays REVIEW_REQUIRED | Project lead |
| Additive delta and overlapping labels | Canonical ledger in domain/delta; exact historical queries | Approved source-derived A/B exercise and every summary reconcile for all five metrics; browser demonstration complete. Original non-censored validation is separate | Domain + controller |
| Recovery and useful real workflow | M4–M7 gates | Approved source-derived desktop/laptop demonstration and delegated M6 guide passed; M7 separate-instance restore, performance and live preservation passed. Subjective usability/value and final release gates remain open; see M7 release matrix | Technical + project lead |

## Open risks and gates

Current platform scope (D-171 / [ADR-092](adr/ADR-092-local-deploy-on-any-docker-host.md)):
any Docker host may run the local deploy through `scripts/deploy.sh` or `scripts/deploy.ps1`.
Windows Docker Desktop is supported for local use and testing, but remains **NOT VERIFIED**
until the owner's Windows test passes. Linux x86_64 remains the verified production and
release-bundle platform; no macOS support is claimed. The M7 scope and evidence below
remain historical.

| Risk | Mitigation / evidence required | Due gate | Owner role |
|---|---|---|---|
| Original non-censored comparison pending | Obtain original reference, fingerprint it, explicitly map relevant fields and classify deliberate model/structure differences under ADR-024 | Separate reference validation | Domain |
| Pilot data lost | User is backup/recovery owner; Policy A is approved. Browser capture/download and separate-instance restore are verified locally. Independent storage remains deferred under ADR-032; retain the device-loss limitation and preserve fallback sources | M7 release / operation; revisit independent storage at pilot review | Requesting project owner |
| Branch explanation unclear | Customer-level A/B example with exact signed contributions and overlapping-tag labels | M5 | Domain + project lead |
| Unmeasured benefits or maintenance load | Repeated before/after workflow timing, exception/support log, actual investment costs | Pilot review | Controller + sponsor |
| Unsupported operational claims | Initial internal scope is Windows/Linux containers by D-063 / ADR-031; macOS/Apple-silicon remains NOT VERIFIED and requires actual-host evidence before expanding support (see D-171 / [ADR-092](adr/ADR-092-local-deploy-on-any-docker-host.md) for the current platform scope) | Initial scope resolved; Mac before expansion | Technical |
| Unreviewed release identity | Earlier candidate e539b3a and delivery a9d663c are evidence-linked; ADR-033 checks and subsequent delivery have their own evidence. Obtain owner approval of the exact updated release identity using the M7 release package | M7 release | Technical + project lead |

## Finance measures

Expected effort, contingency, commercial buffer, quoted effort, actual effort, resource
demand, and monetary cost are different measures. For an invented example, 80 expected hours and 100 quoted hours imply 20 buffer
hours and 25% hours uplift. This is not profit margin, revenue, staffing availability, cash,
or contractual entitlement. Legacy risk may already be in selected scenarios; never
add another contingency bucket implicitly.

For a conservative pilot case, use measured workflow frequency and repeated before/after
review and exception-handling time. Record development, estimator/controller review,
AI/tool bills, onboarding, training, migration/recovery work, support, and maintenance.
Use an approved currency and loaded time valuation. Templates contain blank inputs;
they do not establish a budget or value claim.

Annual net benefit = realized time-saving value + incremental collected contribution
attributable to better change control − recurring support/maintenance/operation cost.
Initial investment is separate. Payback is initial investment divided by positive
monthly net benefit only after those inputs are supported; otherwise it is unknown.

Freed staff time is capacity until expense actually falls or additional contribution
is realized. Do not count the same hours as both labor savings and contribution. Better
change recovery is collected contribution after delivery cost, not quoted revenue.
Tagged effort is not automatically avoidable: shared/fixed work may remain, and tags
overlap. FTE summed across sequential phases is not concurrent headcount.

The sponsor's continue/change/stop review compares measured workflow usefulness and
remaining spend to the recorded cap. Persisting scope, cost, or staffing assumptions
outside accepted V0 boundaries is a future decision, not permission to add ERP features.
