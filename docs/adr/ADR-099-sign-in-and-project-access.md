# ADR-099 — Microsoft Entra ID sign-in and project access

Status: Accepted by the owner on 2026-11-24 (D-190), after the post-presentation grilling session.
Accepts [ADR-068](ADR-068-sign-in-and-roles.md) with the amendments below; where they differ, this ADR wins.
Milestone: *Post-pilot 2: Sign-in and project access*.

## Context

The pilot presentation went well and the tool is to be used at work. Today every reachable client can read and
edit every project (accepted trusted-LAN risk F-20). The organisation signs in with Microsoft accounts
(Entra ID). ADR-004 requires Entra before production authorization or shared attribution.

## Decision

1. **Provider.** Server-mediated OIDC sign-in against one single-tenant Entra ID app registration of the
   organisation, requested through its IT department. Until IT delivers, development and tests use a separate
   test directory. The Entra registration is an owner-approved new external service. Credentials live only in
   the installation's environment, never in Git.
2. **Who may sign in.** Any account of the organisation's directory. A group restriction can be added later
   by configuration. Signing in grants no project access: a signed-in user sees only the projects they hold an
   access grant for, and may create new projects. The one exception is template projects, which every signed-in
   user can read (ADR-101 decision 4).
3. **Roles.** *System admin* (installation-wide: manages users, grants and full backups; there is no implicit
   project access — an admin grants themselves access explicitly and the grant is recorded). Per project:
   *Owner* (edit and share), *Editor* (edit, create baselines), *Viewer* (read and export: CSV, project
   export file and the Jira export instructions for Rovo of D-198 / ADR-103, #744, #753). The creator of a project becomes its Owner. A project always keeps at least one Owner; an
   admin can reassign it. A full backup stays admin-only and necessarily contains every project.
4. **Sharing.** An Owner grants access by typing an email address. If the email matches a user
   who has already signed in, the grant is active immediately. Otherwise it is *pending* until a user whose
   verified sign-in email or UPN matches signs in, then becomes active. Checking at every successful
   non-guest sign-in allows deferred matches and later address changes to take effect. Pending grants are
   visible and revocable. Grant changes are attributed and recorded.
5. **Cutover.** At go-live the owner becomes Owner of every existing project; nobody else has access until
   shared. Historical revisions, Change Sets and baselines keep their `LOCAL_UNVERIFIED` attribution and are
   never relinked to accounts by name or email.
6. **Unprotected local mode.** An explicit configuration keeps today's no-sign-in behaviour for development,
   tests, the guided tour and home use. It is refused when Entra settings are present and is never a fallback
   when sign-in fails.
7. **Edit switch and actor.** The View/Edit switch stays as accident protection, not authorization.
   This amends AGENTS.md invariant 22: the named browser-local profile requirement applies to local Edit
   mode only. In signed-in mode the actor comes from the verified session and local actor headers are
   rejected. Local-mode attribution and immutable historical `LOCAL_UNVERIFIED` assurance are preserved.
8. **Enforcement.** ADR-068 decisions 4, 6 and 8 apply: every read and write path is checked server-side,
   inaccessible projects return a non-disclosing response, and a rollback after go-live never returns to an
   unprotected runtime. [D-193 / ADR-102](ADR-102-authorization-preserving-rollback.md) approves
   the ADR-043 amendment and latches the guard at cutover start.
9. **Hosting.** Where work users reach the application is decided before go-live; sign-in must work on any
   HTTPS host name configured for the installation.
10. **Purge.** Purging a hidden project stays as today (install-time password, backup first) and additionally
    requires a System admin.

## Consequences

Additive migrations for principals, admin grants, project grants (including pending email grants) and their
recorded history. Copy and templates ([ADR-101](ADR-101-copy-between-projects-and-template-projects.md)) use
these grants. Work is split into three tickets: sign-in and local mode, project access enforcement, sharing
and cutover.


Project and System admin grants keep their own attributed history. A grant can
receive one end stamp. A project role change ends the old grant and inserts its
replacement under the project row lock. Grants stay outside project Change Sets,
sequences, baselines and portable project files. The whole-project purge removes
and counts project grant history. Migration 0027 leaves existing projects for
the #601 cutover to assign their first Owner.

Migration 0029 stores the sign-in UPN alongside the selected email and records
duplicate invitations ended by activation as `SUPERSEDED`. An existing active
grant keeps its role. Otherwise, activation uses the highest matching pending
role, preserving the original granter and recording the activating user on the
ended invitation. Ambiguous matches stay pending for the project until the
directory address is resolved.
