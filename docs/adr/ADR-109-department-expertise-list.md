# ADR-109 — Department/Expertise list per project

**Status** Accepted by the owner on 2026-12-03 (ticket #928, part of #923; D-208)

**Context** Work packages carried a free-text `discipline`. Training feedback on
2026-12-03 showed that free text drifts (spelling, case, synonyms) and cannot drive the
Staffing rows or filters reliably. The owner decided on one controlled list per project,
a starter list for new projects and automatic conversion of existing values.

## Decision

1. **Vocabulary.** Add the project-scoped vocabulary `departments` with immutable
   `department_revisions`, following the tag and resource-type pattern of ADR-046 and
   ADR-059: add, rename and retire in Project setup, each its own audited mutation in a
   Change Set; retirement is final; renames are as-of, so baselines and history show the
   name valid at their sequence. Names are unique per project after trimming and case
   folding (`normalizeControlledName`), including retired entries.
2. **Label.** The visible label is "Department/Expertise" everywhere: grid column,
   filters, details, history, help, reports and exports. The Excel sheet is named
   "Departments & Expertise" because Excel forbids "/" in sheet names. Technical
   identifiers and the Jira label prefix `discipline-` stay unchanged, so Jira export
   output changes only in label text.
3. **Reference.** `scope_item_revisions.department_id` references the department of the
   same project (composite foreign key). Only work packages may store one (check
   constraint). New revisions write `department_id` and leave `discipline` null.
4. **Required.** Creating a work package requires an active department. A revision
   enforces the rule only when it changes the department or turns the item into a work
   package; an older unassigned work package can still be edited otherwise. A retired
   entry cannot be newly chosen but stays valid on items that already use it. The editor
   preselects the department of the nearest sibling work package and offers a
   "New department…" shortcut, the shared inline-choice dialog of #931, that adds an entry in
   the open Change Set.
5. **Starter list.** Every new project's bootstrap Change Set adds Project Management,
   Engineering, Software, Testing and Service. Template and imported projects take the
   list from their source instead.
6. **Migration 0032 (additive).** For each project, one department per distinct trimmed
   non-empty discipline of any work-package revision, sorted by name. Values that differ
   only in case are kept as separate entries and reported by a `NOTICE`; the owner
   renames or retires them in Project setup. The entry name is cleaned like the application
   cleans names (edge whitespace removed, at most 200 UTF-16 code units like the editor and
   transfer limit); values that become empty are skipped. When cleaned names collide, the value
   that was already clean keeps the plain name and the others take the next " (n)" that no other
   cleaned or assigned name of the project uses; the migration stops if a duplicate remains, so
   every name is a valid, unique transfer name. `converted_from` records the `btrim` source text.
   Only current work-package revisions are linked; older revisions, baselines and the
   `discipline` text are not changed. Legacy revisions that still hold text resolve to
   their entry through `converted_from`, using the same trimming as the migration: PostgreSQL
   `btrim` strips only the space character, so the application strips only spaces too (tabs,
   line breaks and no-break spaces stay part of the value). Item history compares one resolved
   entry per revision and shows its as-of name, so the migration link and the first edit after
   it are not reported as changes.
7. **Transfer and copy.** Project-transfer format 1.6 adds a top-level `departments`
   list (name, optional `retired`); work packages keep naming their department in
   `discipline`. Files older than 1.6 derive the list from the distinct trimmed
   work-package values, exactly like the migration. Copy between projects maps source
   departments by name in its preview: a match is reused, an ambiguous match needs a
   choice, and an entry with no match is added to the target list (or mapped or dropped
   by the user). An entry is added only when its name is free in the target after trimming and
   case folding, retired entries and earlier additions included; otherwise it must be mapped or
   dropped, so copying never creates a duplicate name.

## Consequences

- Groups no longer show a discipline; their legacy text stays in history only.
- Case-only duplicates from old free text appear as two entries until someone cleans
  them up; nothing is merged silently.
- The workspace snapshot reads one more vocabulary; its query budget rises by one.
