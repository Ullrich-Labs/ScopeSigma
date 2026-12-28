# Architecture Decision Records

These ADRs summarize accepted V0 decisions. ADRs whose status line says **Proposed** (marked "(Proposed)" in the index) are post-pilot design proposals only: they are not accepted, scheduled or authoritative until a later owner decision accepts them. ADR-106 is a verification proposal built on a branch and has its own adoption conditions. The consolidated domain documents contain the complete requirements. If an ADR and a numbered document conflict, the numbered consolidated document wins and the ADR must be updated.

The user's 2026-09-30 clarification is recorded in ADR-024 and the consolidated scope:
M3 is accepted, censored-source data is context, and original-reference comparison
is separate. ADR-025 records the M4A integrity-performance correction and its tests.

## Index

Each ADR's status line is authoritative; this index lists only the later decisions that amend or
supersede part of it. Decision numbers are in [02_DECISION_REGISTER.md](../02_DECISION_REGISTER.md).
Unused and reserved numbers (gaps in this list) are stated in the register's
[numbering note](../02_DECISION_REGISTER.md#numbering).

| ADR | Title | Later amendments |
|---|---|---|
| [ADR-001](ADR-001-multi-project-postgresql.md) | Multi-project PostgreSQL application | — |
| [ADR-002](ADR-002-stable-uuid-and-revisions.md) | Stable UUID identity and immutable revisions | — |
| [ADR-003](ADR-003-nextjs-modular-monolith.md) | Next.js TypeScript modular monolith | Extended by D-149 / [ADR-083](ADR-083-one-build-switchable-modules-and-slots.md) (optional features as per-instance modules and slots) |
| [ADR-004](ADR-004-local-identity-then-entra.md) | Local unverified identity in V0 | D-082 / [ADR-040](ADR-040-per-browser-local-attribution.md); D-097 / [ADR-044](ADR-044-required-named-local-identity.md) (server default actor and visible labels superseded) |
| [ADR-005](ADR-005-normalized-phases.md) | Normalized phases and explicit allocations | Working resolution partially superseded by D-089 / [ADR-045](ADR-045-phase-allocations-follow-current-phase-revision.md) |
| [ADR-006](ADR-006-versioned-calculators.md) | Named, versioned calculator profiles | D-166 / [ADR-088](ADR-088-installation-wide-configured-calculators.md) (post-V0 configured authoring); D-191 / [ADR-100](ADR-100-pert-calculator-and-calculator-type-extension.md) (PERT and calculator type extension) |
| [ADR-007](ADR-007-baselines-and-change-sets.md) | Whole-project baselines and Change Sets | — |
| [ADR-008](ADR-008-daily-and-calculation-review.md) | Daily View and Calculation Review | D-137 / [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md) (tab names, docked details pane) |
| [ADR-009](ADR-009-excel-parity-before-improvement.md) | Excel parity before improvement | Superseded for product delivery by [ADR-024](ADR-024-product-led-delivery-and-original-source-validation.md) |
| [ADR-010](ADR-010-concurrency-and-project-lock.md) | Serialized project commits and stale-edit detection | — |
| [ADR-011](ADR-011-sharepoint-document-role.md) | SharePoint is future document storage | — |
| [ADR-012](ADR-012-direct-only-v0-rollup.md) | Direct leaf estimates and pure group rollups in V0 | — |
| [ADR-013](ADR-013-project-sequence-baseline-consistency.md) | Project sequence as consistency boundary | — |
| [ADR-014](ADR-014-containerized-cross-platform-runtime.md) | Containerized cross-platform runtime | [ADR-031](ADR-031-windows-only-initial-internal-release.md); D-079/D-080 / [ADR-039](ADR-039-dell-linux-release-and-production-runtime.md) (operated runtime) |
| [ADR-015](ADR-015-current-source-legacy-parity-boundary.md) | Current-source legacy parity boundary | Delivery-gate interpretation superseded by [ADR-024](ADR-024-product-led-delivery-and-original-source-validation.md) |
| [ADR-016](ADR-016-resource-requirements-and-fte-units.md) | Resource requirements and FTE assignment units | Working-state phase resolution amended by D-089 / [ADR-045](ADR-045-phase-allocations-follow-current-phase-revision.md) |
| [ADR-017](ADR-017-source-neutral-identifiers-and-format-profiles.md) | Source-neutral identifiers and format profiles | — |
| [ADR-018](ADR-018-real-workbook-evidence-not-seed-data.md) | Real workbook is evidence, not seed data | — |
| [ADR-019](ADR-019-project-bootstrap-transaction.md) | Atomic project bootstrap transaction | — |
| [ADR-020](ADR-020-legacy-package-and-content-fingerprints.md) | Legacy package and authoritative-content fingerprints | — |
| [ADR-021](ADR-021-legacy-blank-size-positive-estimate.md) | Legacy blank-size positive estimate | — |
| [ADR-022](ADR-022-resolve-shared-selection-formulas.md) | Resolve shared legacy selection formulas | Index-based resolution amended by D-108 / [ADR-054](ADR-054-legacy-importer-on-re-saved-and-original-workbooks.md) |
| [ADR-023](ADR-023-m3-corrective-integrity-and-calculation-contract.md) | M3 corrective integrity and calculation contract | — |
| [ADR-024](ADR-024-product-led-delivery-and-original-source-validation.md) | Product-led delivery and original-source validation | — |
| [ADR-025](ADR-025-bounded-current-state-integrity-checks.md) | Bounded current-state integrity checks | — |
| [ADR-026](ADR-026-m6-advancement-and-pending-real-project-evidence.md) | M6 advancement and pending real-project evidence | — |
| [ADR-027](ADR-027-bounded-baseline-ownership-seal.md) | Bounded baseline ownership validation | — |
| [ADR-028](ADR-028-delegated-guide-verification-and-m7-advancement.md) | Delegated guide verification and conditional M7 advancement | — |
| [ADR-029](ADR-029-bounded-current-estimate-validation.md) | Bounded current-estimate validation | — |
| [ADR-030](ADR-030-bounded-baseline-parent-closure.md) | Bounded baseline parent closure | — |
| [ADR-031](ADR-031-windows-only-initial-internal-release.md) | Windows-only initial internal release scope | Release platform amended by D-079 / [ADR-039](ADR-039-dell-linux-release-and-production-runtime.md) |
| [ADR-032](ADR-032-interim-local-backups-and-owner.md) | Interim local backups and accountable owner | D-132 / [ADR-072](ADR-072-connected-usb-interim-pilot-backups.md) (interim connected USB and coverage); D-081 (pilot gate); D-068 / D-079 / [ADR-039](ADR-039-dell-linux-release-and-production-runtime.md) |
| [ADR-033](ADR-033-browser-database-backup-download.md) | Browser download of a fresh database backup | D-068 / [ADR-035](ADR-035-explicit-request-host-validation.md) (Host allowlist); D-088 (file names) |
| [ADR-034](ADR-034-git-delivered-linux-handoff.md) | Git-delivered Linux handoff | — |
| [ADR-035](ADR-035-explicit-request-host-validation.md) | Explicit request Host validation | Post-deployment probe wording amended by D-117 |
| [ADR-036](ADR-036-bp2-current-pointer-and-summary-consistency.md) | BP2 current-pointer and baseline-summary consistency | F-14 amendment (2026-11-01); maintenance corrections 0017, 0018 |
| [ADR-037](ADR-037-direct-development-and-independent-review.md) | Direct development and independent review | D-083 (superseded by D-095); delivery workflow amended by D-084 / [ADR-041](ADR-041-task-branches-isolated-worktrees-and-role-routing.md); D-147 / [ADR-081](ADR-081-pull-requests-review-agent-merge-and-bundles.md) (changes reach `main` through a reviewed PR, merged by a review agent) |
| [ADR-038](ADR-038-guided-tour.md) | In-app guided tour on fresh practice projects | D-102/D-103 / [ADR-049](ADR-049-hidden-projects-and-super-admin-project-purge.md) (practice projects created hidden); D-137 / [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md) (tour through menus and the pane) |
| [ADR-039](ADR-039-dell-linux-release-and-production-runtime.md) | Dell Linux release platform, trusted-LAN access and production runtime | Deployment approval amended by D-093 / [ADR-043](ADR-043-standing-approval-for-task-completion-and-environment-cleanup.md); private Tailscale access approved by D-129 / [ADR-069](ADR-069-private-tailscale-access.md); platform wording amended by D-171 / [ADR-092](ADR-092-local-deploy-on-any-docker-host.md) |
| [ADR-040](ADR-040-per-browser-local-attribution.md) | Per-browser local attribution | D-097 / [ADR-044](ADR-044-required-named-local-identity.md) |
| [ADR-041](ADR-041-task-branches-isolated-worktrees-and-role-routing.md) | Task branches, isolated task worktrees and role-based agent rules | Routing amended by D-095; D-147 / [ADR-081](ADR-081-pull-requests-review-agent-merge-and-bundles.md) (changes reach `main` through a reviewed PR, merged by a review agent); D-148 / [ADR-082](ADR-082-tiered-verification-gate.md) (tiered gate) |
| [ADR-042](ADR-042-read-only-phase-plan-view.md) | Read-only phase Plan view | D-137 / [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md) (guarded Plan entry) |
| [ADR-043](ADR-043-standing-approval-for-task-completion-and-environment-cleanup.md) | Standing approval to ship completed tasks and clean up environments | D-147 / [ADR-081](ADR-081-pull-requests-review-agent-merge-and-bundles.md) (changes reach `main` through a reviewed PR, merged by a review agent); D-148 / [ADR-082](ADR-082-tiered-verification-gate.md) (tiered gate) |
| [ADR-044](ADR-044-required-named-local-identity.md) | Required named local identity | D-137 / [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md) (avatar launcher) |
| [ADR-045](ADR-045-phase-allocations-follow-current-phase-revision.md) | Phase allocations follow the current phase revision | — |
| [ADR-046](ADR-046-project-setup-screen-and-vocabulary-batch.md) | Project setup screen and additive vocabulary batch | D-100 / [ADR-048](ADR-048-persistent-edit-mode.md); decision 3 superseded by D-113 / [ADR-059](ADR-059-vocabulary-rename-and-retire.md) |
| [ADR-047](ADR-047-field-help-explainers.md) | Field help explainers with a header switch | D-137 / [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md) (Help-menu switch, header help on hover/focus) |
| [ADR-048](ADR-048-persistent-edit-mode.md) | Persistent Edit mode | D-137 / [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md) (amber bar, Change Set placement, return after save, guarded navigation) |
| [ADR-049](ADR-049-hidden-projects-and-super-admin-project-purge.md) | Hidden projects and super-admin project purge | Decision B1 and the B3 token check amended by D-107 / [ADR-053](ADR-053-install-time-admin-password-and-purge-login.md); D-137 / [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md) (switcher placement); D-190 / [ADR-099](ADR-099-sign-in-and-project-access.md) decision 10 (System admin required for purge) |
| [ADR-050](ADR-050-project-export-and-import.md) | Project export and import in one transfer format | Round trip amended by D-119 / [ADR-061](ADR-061-legacy-blank-type-unknown-size-guard.md) decision 2; Decision 4 (new project only) amended by D-110 / [ADR-056](ADR-056-refresh-import-into-existing-project.md); D-137 / [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md) (Export ▾ and switcher launchers) |
| [ADR-052](ADR-052-project-import-provenance-and-bootstrap.md) | Project import: provenance, bootstrap relation and limits | Decision 2 amended by D-120 / [ADR-062](ADR-062-import-and-refresh-change-sets-closed-at-insert.md) |
| [ADR-053](ADR-053-install-time-admin-password-and-purge-login.md) | Install-time admin password and dedicated purge login | D-190 / [ADR-099](ADR-099-sign-in-and-project-access.md) decision 10 (System admin required for purge) |
| [ADR-054](ADR-054-legacy-importer-on-re-saved-and-original-workbooks.md) | Legacy PSP importer on re-saved and original workbooks | — |
| [ADR-055](ADR-055-customer-delta-report.md) | Customer-ready Baseline/Delta report | D-137 / [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md) (report link in Export ▾) |
| [ADR-056](ADR-056-refresh-import-into-existing-project.md) | Refresh import into an existing project | Commit step 3 amended by D-120 / [ADR-062](ADR-062-import-and-refresh-change-sets-closed-at-insert.md); D-137 / [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md) (Refresh from file in the switcher) |
| [ADR-059](ADR-059-vocabulary-rename-and-retire.md) | Rename and retire controlled vocabulary entries | — |
| [ADR-061](ADR-061-legacy-blank-type-unknown-size-guard.md) | Legacy blank-type / unknown-size write guard and v2 publication compatibility | — |
| [ADR-062](ADR-062-import-and-refresh-change-sets-closed-at-insert.md) | Import and refresh change sets are closed at insert | Decision 5 amended by D-122 / [ADR-063](ADR-063-legacy-import-change-sets-closed-at-insert.md) |
| [ADR-063](ADR-063-legacy-import-change-sets-closed-at-insert.md) | Legacy workbook import change sets are closed at insert | — |
| [ADR-064](ADR-064-accessibility-defect-fixes-before-pilot.md) | Accessibility defect fixes before pilot start | D-137 / [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md) (mode-menu accessible name, axe coverage) |
| [ADR-065](ADR-065-restore-into-new-project-and-single-project-backup.md) | Restore into a new project and single-project backup (Proposed) | — |
| [ADR-066](ADR-066-change-log-and-compensating-revert.md) | Global change log and compensating revert (Proposed; decision 1 accepted for one project) | Decision 1 accepted as read-only Project history by D-199 ([amendment 2026-11-28](ADR-066-change-log-and-compensating-revert.md#amendment-2026-11-28-read-only-project-history-accepted-d-199)) |
| [ADR-067](ADR-067-move-dialog-reorder-and-reparent.md) | Move dialog for reorder and re-parent (Proposed) | — |
| [ADR-068](ADR-068-sign-in-and-roles.md) | Sign-in and roles | D-190 / [ADR-099](ADR-099-sign-in-and-project-access.md) (accepted with amendments) |
| [ADR-069](ADR-069-private-tailscale-access.md) | Private Tailscale access to the Dell runtime | — |
| [ADR-070](ADR-070-built-in-calculators-provisioned-on-project-creation.md) | Built-in calculators provisioned on project creation | — |
| [ADR-071](ADR-071-refresh-reapplication-warning.md) | Refresh re-application warning | — |
| [ADR-072](ADR-072-connected-usb-interim-pilot-backups.md) | Connected USB as the interim pilot backup destination | — |
| [ADR-073](ADR-073-percentage-presentation-and-numeric-entry.md) | Percentage presentation and restricted numeric entry (D-133) | D-134 amendment (estimate footer, sizing, two-decimal entry); D-137 / [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md) (estimate editor hosted in the pane) |
| [ADR-074](ADR-074-persistent-dialog-actions.md) | Persistent actions across dialogs (D-135) | D-137 / [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md) (footer pattern in the pane; item editor width) |
| [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md) | Workspace shell and details-pane redesign (D-137) | — |
| [ADR-076](ADR-076-balanced-agent-routing-and-review.md) | Balanced agent routing and risk-tiered independent review (D-138) | D-140 / [ADR-077](ADR-077-streamlined-v0-acceptance-and-multi-server-verification.md) (multi-server gate limit) |
| [ADR-077](ADR-077-streamlined-v0-acceptance-and-multi-server-verification.md) | Streamlined V0 acceptance and multi-server verification (D-139, D-140) | — |
| [ADR-078](ADR-078-walkthrough-keyboard-and-editing-shortcuts.md) | Walkthrough feedback: mode toggle, keyboard shortcuts and editing defaults (D-143) | — |
| [ADR-079](ADR-079-read-only-calculator-version-catalogue.md) | Read-only calculator version catalogue (D-145, F-010 first step) | D-166 / [ADR-088](ADR-088-installation-wide-configured-calculators.md) (post-V0 authoring/Edit behavior) |
| [ADR-080](ADR-080-spec-gate-estimates-and-skill-routing.md) | Spec gate, ticket estimates and skill routing (D-146) | D-147 / [ADR-081](ADR-081-pull-requests-review-agent-merge-and-bundles.md) (orchestrator `code-review` step moved to the merging review agent; bundle branches) |
| [ADR-081](ADR-081-pull-requests-review-agent-merge-and-bundles.md) | Pull requests for every change, merge by a separate review agent, and bundled verification (D-147) | D-148 / [ADR-082](ADR-082-tiered-verification-gate.md) ("required gate" means the computed tier) |
| [ADR-082](ADR-082-tiered-verification-gate.md) | Tiered verification gate: fast gate for routine changes, full gate for risky changes and nightly (D-148) | D-202 / [ADR-106](ADR-106-per-change-gate-and-nightly-net.md) (proposed) |
| [ADR-083](ADR-083-one-build-switchable-modules-and-slots.md) | One build with per-instance switchable modules and slots, post-V0 design rule (D-149) | — |
| [ADR-084](ADR-084-header-bug-report-to-issue-tracker.md) | Header "Report a bug" button that files an issue in the tracker (D-151) | D-160 (no GitLab provider is planned; GitHub stays the only tracker); D-165 / [ADR-087](ADR-087-diagnosis-log-and-page.md) (opt-in diagnosis log extract in a report); superseded by ADR-091 (D-170) |
| [ADR-086](ADR-086-release-installation-update-procedure.md) | Update procedure for running release installations (D-164) | Platform wording amended by D-171 / [ADR-092](ADR-092-local-deploy-on-any-docker-host.md) |
| [ADR-087](ADR-087-diagnosis-log-and-page.md) | Diagnosis log and diagnosis page (D-165) | — |
| [ADR-088](ADR-088-installation-wide-configured-calculators.md) | Installation-wide configured calculators after V0 (D-166, #76/#110) | D-191 / [ADR-100](ADR-100-pert-calculator-and-calculator-type-extension.md) (PERT and calculator type extension) |
| [ADR-089](ADR-089-retire-legacy-workbook-import.md) | Retire the legacy workbook importer; preserve calculators, provenance and project transfer | Accepted 2026-11-13, D-167 |
| [ADR-090](ADR-090-recorded-actual-effort-per-work-package.md) | Recorded actual effort per work package (D-168, #155) | D-200 / [ADR-104](ADR-104-project-progress-view.md) (comparison in the Progress view only); D-201 / [ADR-105](ADR-105-logged-effort-from-jira.md) (total may come from a Jira file) |
| [ADR-091](ADR-091-bug-report-prefilled-github-link.md) | Report a bug opens a prefilled GitHub new-issue link; server filing and token removed (D-170, #206) | Accepted 2026-11-15, D-170 |
| [ADR-092](ADR-092-local-deploy-on-any-docker-host.md) | Local deploy on any Docker host (mirrored `scripts/deploy.sh` / `deploy.ps1`, LF line endings); Linux x86_64 stays the verified production platform (D-171, #223) | Accepted 2026-11-15, D-171 (Windows local deploy NOT VERIFIED); amends ADR-039 and the ADR-086 platform wording |
| [ADR-093](ADR-093-rework-prevention-rules.md) | Rework prevention rules from the post-V0 retrospective (D-173) | — |
| [ADR-094](ADR-094-native-macos-development-runtime.md) | Native macOS development runtime, staged (Linux-only test classification, gate wrapper and validator first; native fast gate, cluster supervisor deferred); Docker stays a backend (Accepted 2026-11-23, D-183, #531) | Would amend D-037 / ADR-014 (development loop only, deferred stages only) |
| [ADR-095](ADR-095-native-full-gate-authoritative.md) | Native full gate as authoritative gate: deferred, conditional; Linux gate stays authoritative (Accepted 2026-11-23, D-184, #532) | Separate approval required to amend ADR-082 |
| [ADR-096](ADR-096-secondary-dell-target-and-multi-arch-release.md) | Dell as secondary target; multi-arch Linux image release (Accepted 2026-11-23, D-185, #533) | Amends the release target in ADR-039 and ADR-092 |
| [ADR-097](ADR-097-macos-production-profile-later.md) | macOS production profile, later (Accepted 2026-11-23, D-186, #534) | Separate approved spec required to amend ADR-039 and ADR-086 |
| [ADR-098](ADR-098-read-only-staffing-evidence-view.md) | Read-only Staffing evidence view (D-189, #578) | Evidence mode replaced by D-209 / [ADR-110](ADR-110-calculated-staffing-view.md) |
| [ADR-099](ADR-099-sign-in-and-project-access.md) | Microsoft Entra ID sign-in and project access (D-190) | — |
| [ADR-100](ADR-100-pert-calculator-and-calculator-type-extension.md) | Built-in PERT calculator and adding calculator types (D-191) | — |
| [ADR-101](ADR-101-copy-between-projects-and-template-projects.md) | Copy between projects and template projects (D-192) | — |
| [ADR-102](ADR-102-authorization-preserving-rollback.md) | Authorization-preserving rollback and access shutdown (D-193, #619) | Amends ADR-043 decision 2 and implements ADR-068 decision 8 as accepted by ADR-099 |
| [ADR-103](ADR-103-jira-export-package.md) | Jira export as a file package (D-198) | 2026-11-28 amendment: Rovo only (#753); 2026-12-09 amendment: Export and Epic ticks (D-224, #1040) |
| [ADR-104](ADR-104-project-progress-view.md) | Project progress view: planned against actual effort, completion per work package (D-200, #762) | Amends ADR-090 decision 7 for this view. Extended by [ADR-114](ADR-114-progress-phase-detail.md); decisions 5–7 amended by D-218 / [ADR-115](ADR-115-progress-gantt-status-date.md); decision 2 (entered only) replaced by D-221 / [ADR-117](ADR-117-automatic-completion-and-verdict-rows.md). |
| [ADR-105](ADR-105-logged-effort-from-jira.md) | Logged effort from a Jira file into recorded actual effort (D-201, #746) | Amends ADR-090 decision 1; carries out ADR-103 decision 11. Decision 7 amended by D-219 / [ADR-116](ADR-116-weekly-hours-import-and-csv.md) |
| [ADR-106](ADR-106-per-change-gate-and-nightly-net.md) | Per-change gate and nightly verification (Proposed, D-202) | — |
| [ADR-108](ADR-108-service-and-admin-duration-calculators.md) | Service and Admin duration calculators (D-205, #598, #920) | Carries out ADR-100 decision 4 |
| [ADR-109](ADR-109-department-expertise-list.md) | Department/Expertise list per project (D-208, #928) | Applies the ADR-046/ADR-059 vocabulary pattern |
| [ADR-110](ADR-110-calculated-staffing-view.md) | Calculated Staffing view for every project (D-209, #929) | Amends ADR-098 |
| [ADR-111](ADR-111-work-package-contract-type.md) | Work-package contract type (D-211, #934) | Adds a nullable contract type to work packages |
| [ADR-113](ADR-113-ms-project-export-with-merge-key.md) | MS Project export with a merge key (D-215, #937) | Read-only export; no migration |
| [ADR-114](ADR-114-progress-phase-detail.md) | Progress phase detail and contract split (D-216, #1017) | Extends ADR-104 decision 7. Withdrawn by D-218 / [ADR-115](ADR-115-progress-gantt-status-date.md) |
| [ADR-115](ADR-115-progress-gantt-status-date.md) | Progress Gantt, status date and plain labels (D-218, #1020) | Amends ADR-104 decisions 5–7; withdraws ADR-114. Amended by D-219 / [ADR-116](ADR-116-weekly-hours-import-and-csv.md); decisions 3–4 by D-221 / [ADR-117](ADR-117-automatic-completion-and-verdict-rows.md); decision 1 (Forecast at finish) by D-222 / [ADR-118](ADR-118-billing-packages-and-remaining-effort.md) |
| [ADR-116](ADR-116-weekly-hours-import-and-csv.md) | Weekly hours: import week, blocking and CSV export (D-219, #1021) | Amends ADR-105 decision 7, ADR-104 (exports) and ADR-115 decision 8. Decisions 2 and 6 amended by D-223 (#1042, close a week by hand) |
| [ADR-117](ADR-117-automatic-completion-and-verdict-rows.md) | Progress: automatic completion and verdict rows (D-221, #1041) | Replaces ADR-104 decision 2 (entered only); amends ADR-115 decisions 3–4 |
| [ADR-118](ADR-118-billing-packages-and-remaining-effort.md) | Billing packages and remaining effort (D-222, #1043) | Amends ADR-104 decision 5 and ADR-115 decision 1 (Forecast at finish) |
| [ADR-119](ADR-119-customer-report-company-logo.md) | Customer report whole hours and company logo | D-225, #1058 |
| [ADR-120](ADR-120-customer-workbook-copy.md) | Copy hours and remaining effort for the customer workbook | D-226, #1044; amends ADR-116 decision 7 |
