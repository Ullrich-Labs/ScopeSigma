# Glossary

Terms resolved in design sessions. The authority documents (`docs/00_AUTHORITY_AND_V0_SCOPE.md`,
`docs/04_DOMAIN_MODEL.md`) win on conflict.

## Access

- **System admin**: a signed-in user who manages users, access grants and full backups for the whole
  installation. Has no implicit access to any project's content. _Avoid_: superuser, root.
- **Access grant**: permission for one user on one project with a role (Owner, Editor or Viewer).
- **Pending grant**: an access grant made to an email address of a person who has not signed in yet; it becomes
  active at their first sign-in.
- **Owner**: project role that may edit the project and share it. Every project has at least one.
- **Editor**: project role that may edit the project and create baselines, but not share it.
- **Viewer**: project role that may read and export the project, but not change it.
- **Unprotected local mode**: an installation configured without sign-in, where everyone who reaches it can
  read and edit everything. _Avoid_: guest mode, fallback.

## Reuse

- **Copy**: creating new items in a target project from a subtree of another project. The copy is independent
  of its source afterwards. _Avoid_: clone, link, move.
- **Template project**: a normal project flagged as a template, readable by every signed-in user, used as a
  source for copies and new projects. _Avoid_: template version.
- **Template library**: the list of top-level groups of all template projects, from which a group can be
  inserted.

## Calculators

- **PERT calculator**: the built-in three-point calculator: optimistic, most likely and pessimistic hours per
  line, with contingency from the spread at a chosen confidence level.
- **Confidence level**: P50, P80 or P90; the chance that the actual effort stays within expected effort plus
  contingency under the PERT assumption.

## Jira export

- **Jira export**: a one-off package, made from ticked groups of one project, for creating epics and issues in
  Jira. The application keeps no link to Jira afterwards. _Avoid_: sync, integration, Jira project export.
- **Phase epic**: the Jira epic for one ticked group in one phase.
- **Work-package ID label**: the Jira label that carries a work package's stable ID. All issues made from one
  work package share it, so they can be recognised as one work package.
- **Rovo**: the AI assistant inside Jira that reads the export's instructions and creates the items.

## Billing and reporting

- **Billing package**: the customer's unit for billing and monthly reporting, with an ID (for example AP-001 or
  CR08), a name and a Modul. It contains many work packages; a group or a work package is assigned to it, and the
  nearest assignment up the tree wins (D-222 / ADR-118). _Avoid_: work package, AP (as a ScopeSigma term), activity.
- **Remaining effort**: per work package, current planned hours − hours spent, never below 0; with a hand-entered
  completion, current planned hours × (1 − completion). A billing package shows the sum.
- **Activity**: a column of the customer's legacy workbook, not a ScopeSigma concept. Map its content to groups and
  billing packages instead. _Avoid_: using it as a name for groups, work packages or billing packages.
