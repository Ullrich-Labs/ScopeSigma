# ADR-068 — Sign-in and roles

Status: Proposed 2026-11-03 (D-128 / F-008, evening-run task 11). Accepted with amendments on 2026-11-24 by D-190 / [ADR-099](ADR-099-sign-in-and-project-access.md), which wins where they differ.

Recorded base: `f4ab3ee`. Detail, estimates and acceptance outline:
[post-pilot draft, F-008](../planning/POST_PILOT_DESIGN_DRAFTS.md#f-008).

## Context

F-008 depends on backlog item 2, Entra ID and project authorization. It asks for admin-only full backups,
single-project backups for project users, and admin-controlled project editing policies such as multi-edit.

- `src/identity/identity-provider.ts` and `src/db/schema/core.ts` include `ENTRA_VERIFIED` as an assurance,
  but the identity-source enum is LOCAL only. `src/application/project-command-schemas.ts` accepts only
  `LOCAL_UNVERIFIED` actors. There is no Entra session/callback, membership/role table or project policy.
- `src/application/local-attribution.ts`, `baseline-http.ts` and
  `src/features/attribution/browser-actor.ts` accept explicit local actor headers and require a named profile
  before Edit. Optional email/initials stay in the browser. These are unverified attribution, not sign-in.
- `src/application/admin-session.ts`, `admin-http.ts` and `src/app/api/admin/session/route.ts` implement
  ADR-053's install-time shared-password capability with in-memory bearer sessions. It protects purge,
  not named-user authorization. `src/application/backup-download-http.ts` has no admin-session gate.
- D-100 / ADR-048 superseded D-090: persistent Edit is implemented; its per-project Allow multi-edit and
  per-user switches are not. Persistent Edit does not mean a multi-item database mutation.

F-20 remains an accepted trusted-LAN risk: reachable clients can read/edit every project and download all-project
data. Host/Origin checks do not authenticate users. ADR-004 requires Entra before production authorization,
trustworthy shared attribution or external/customer access. This draft does not claim that boundary is met.

## Decision (proposed)

1. **Entra prerequisite.** Implement server-mediated OIDC sign-in with a maintained library, strict tenant/
   issuer/audience verification, PKCE/state/nonce and protected server sessions. Use verified tenant/object
   identity, not local name/email/browser UUID. Confirm current protocol/library details at implementation.
   Owner approval and tenant/callback/credential arrangements precede any external service configuration.
2. **Small capability model.** Begin with system administrator and per-project editor/viewer grants. Only
   system administrators may capture a full backup or administer grants/policies. Project members may read,
   export and download that project's backup; editors may perform permitted project mutations. Default deny
   without a project grant. Decide explicit admin browsing override separately; full-dump access necessarily
   discloses all projects even if normal browsing requires grants.
3. **Restore and purge are separate powers.** Initially only admins initiate new-project restore, with
   destination grants assigned afresh and current owner restore approval retained. Later project-user restore
   needs an explicit create/restore capability. Retain hidden-project, password, backup-first and dedicated
   purge-login safeguards until the owner accepts a separate replacement; a shared password cannot bypass
   project authorization. No ordinary hard deletion is introduced.
4. **Cover reads and writes.** Enforce service/route permissions on lists/counts, scope/history, plans,
   baselines/delta/reports, transfer/import/refresh, global log, archives, backup downloads and admin paths.
   Filter the global log before pagination. Do not merely hide buttons. Authorise before receipt disclosure
   and recheck current grants/policy under the project write lock before mutation or replay. Document lock
   order with global admin grants; do not call Entra while holding a project lock. CLI/operations credentials
   remain a separately documented operator boundary.
5. **Bind every material write to an explicit actor.** Authenticated mode derives it from the verified session
   and rejects local-header spoofing. Verified new writes may store `ENTRA_VERIFIED`; old users, revisions,
   Change Sets, baselines and audit evidence remain `LOCAL_UNVERIFIED`. Never link history by name/email or
   relabel it as authenticated. No visible assurance labels are introduced. Changing the local-only actor
   contract requires explicit acceptance of this future identity boundary.
6. **No permissive fallback.** Recommend no local-write fallback in an authenticated instance. Any retained
   local deployment mode must be a separate, explicitly unprotected configuration, not an outage bypass.
   Keep Host/same-origin/JSON protections and CSRF safeguards. Missing session is 401; denied capability is
   403 or a uniform non-disclosing 404 for inaccessible projects. Logout clears sensitive client caches.
7. **Editing policy is separate from permission.** Retain View default and D-100 persistent Edit initially.
   If pilot evidence warrants a policy, admins may choose persistent Edit allowed or return to View after
   save, through an attributed revisioned project mutation. This is a new policy decision, not an existing
   D-090 setting. It controls accident protection only; server edit permission remains independent. A true
   multi-item edit workflow needs a separate design and is not implied here.

8. **Cutover and rollback keep the barrier.** Authentication becomes active in one recorded deploy that
   enables enforcement for every protected path at once (reads, writes, exports, reports, backups, log, admin),
   with probes that check unauthenticated and unprivileged requests are refused. Once that audience has
   access, the ADR-043 immediate rollback to the previous image/`.env` must not return to an unprotected
   runtime: the rollback target is the last authorization-enforcing image, or, if none exists (first cutover),
   an access shutdown (stop serving the application at the proxy) until a fixed image ships. This needs an
   owner-approved amendment of the ADR-043 rollback rule for authenticated deployments, and rollback/shutdown
   is rehearsed and tested before the cutover. [D-193 / ADR-102](ADR-102-authorization-preserving-rollback.md)
   approves the amendment and defines the enforcing rollback and app shutdown procedure.

Expected additive migrations cover verified principal mappings/identity-source support, global administrator
grants, composite project memberships, immutable permission evidence and revisioned project policy/current
pointer. Session storage depends on library choice. These structures are not implemented or named here.
Project membership/policy writes follow lock-first Change Set, request replay, base-revision 409, immutable
revision and sequence rules; global admin grants need a separate serialised attributed global audit transaction.
Old user foreign keys and historical names stay immutable. Backups preserve historical attribution but restore
never activates old grants/sessions. Policy/access are not added to baseline content or calculation state.

## Options considered

- **Local names or the install-time admin password as roles:** small effort, but neither proves named identity
  nor project membership. Rejected; cannot satisfy ADR-004.
- **Entra sign-in plus local project grants:** recommended; fits the accepted identity direction and supports
  auditable project policies, with tenant/operations and permission-coverage costs.
- **Local accounts or another provider:** could suit other hosts but adds credential recovery and changes the
  identity direction. Requires a separate owner decision; not assumed in this draft.

## Consequences

- Admin-only full backup and private project-user operations wait for complete Entra/project authorization.
  F-005 capture alone reduces artifact contents but cannot enforce privacy under F-20.
- Hidden remains list organisation, never authorization. The ADR-053 capability session is not reused as an
  authenticated user session; any eventual break-glass path needs an explicit owner design.
- UI shows real sign-in/session-expiry states only when implemented. View/Edit continues to prevent accidents,
  and local historical attribution is never described as authenticated. No new external/public exposure follows.
- Estimate: **L, 15–25 engineering days**, assuming an approved tenant/app registration, working HTTPS callbacks,
  maintained library and small role matrix; includes permission audit, migrations, tests and review fixes.
  Excludes tenant procurement, multi-provider accounts, delegated project admins and customer-facing release.
- Acceptance covers tenant/session/CSRF failures, local-header spoofing, default-deny role matrix through direct
  HTTP/services, all reads/writes/downloads/replays, revocation races, policy 409s, admin recovery and purge
  separation, cutover probes and a rehearsed authorization-preserving rollback/access shutdown. Verify old
  history unchanged, clean/upgrade/recovery migrations, full isolated gate, both browser
  widths and an approved non-production Entra tenant rehearsal. Mocks alone do not prove readiness.

## Open questions for the owner

1. Which tenant/app registration, callback, credential custody and first-admin/recovery arrangements apply?
2. Accept admin/editor/viewer initially, default deny and explicit admin project browsing grants? Recommended: yes.
3. Should viewers download project backups, and who may create/restore destination projects after the first release?
4. Retain D-100 unless pilot evidence calls for an admin-controlled persistence policy? Recommended: yes.
5. Should any separate local deployment mode or break-glass purge path remain, and under which explicit boundary?
6. Approve amending the ADR-043 rollback rule for authenticated deployments (no rollback to an unprotected
   runtime; access shutdown on a failed first cutover)? Recommended: yes.

Related: [ADR-065](ADR-065-restore-into-new-project-and-single-project-backup.md),
[ADR-066](ADR-066-change-log-and-compensating-revert.md), [ADR-067](ADR-067-move-dialog-reorder-and-reparent.md), and
[dependency/owner decisions](../planning/POST_PILOT_DESIGN_DRAFTS.md#cross-feature-dependencies-order-and-owner-decisions).
