# ADR-103 — Jira export as a file package

Status: Accepted by the owner on 2026-11-28 (D-198), after a grilling session and a trial in the owner's Jira
test space. Amends the D-096 freeze and the "Jira imports are future" statement in docs/01 for this feature only.
Ticket #744 ships the mode "epics and work packages" with the details the owner approved on 2026-11-28 after three
Rovo trials (section "Approved details"); ticket #745 adds the other two modes and the Story work type (section
"Modes and work type"). docs/PRODUCT.md keeps a
connection to Jira among the features not to present as working. Amended on 2026-11-28 by the owner after the first
real test (#753): the export is Rovo only; the Jira importer fallback and the separate data file are withdrawn (see
"Amendment 2026-11-28" at the end). Amended again on 2026-11-28 after the owner's importer test (#757): a two-step
route through Jira's CSV importer returns next to Rovo (see "Amendment 2026-11-28 — two-step importer route").

## Context

The owner wants to hand selected groups and work packages to the delivery team in Jira Cloud, with estimates
and tags, without creating a whole Jira project and without subtasks. Logged effort should later come back
into the recorded actual effort of ADR-090.

Three transfer routes were compared: a file loaded in Jira, a direct connection from the application to Jira,
and a file handed to Rovo, the AI assistant inside Jira. A direct connection needs a stored Jira token, a new
external service approval and handling of half-finished exports. A file needs none of that.

Trial on 2026-11-28, synthetic data: a hand-made package of 6 epics and 13 issues (work packages split over two
and three phases, three group levels, tags with spaces, a half-hour estimate, a title with comma, quotes and an
umlaut) was pasted into Rovo. Rovo created all 19 items as specified. Pasting the same package again made Rovo
list every item as a duplicate and create nothing.

## Decision

1. **Instructions for Rovo, not a connection.** The application produces an instruction text for Rovo that
   contains the data as one CSV block. Rovo is the only route (amended 2026-11-28, #753). The instructions require a closing summary from Rovo (items
   created, total hours, rows skipped with the reason) so the result can be checked. The application stores no Jira credentials, calls no outside
   service and keeps no record of past exports.
2. **Selection.** The user ticks groups in the current working state of one project. Everything below a ticked
   group is included; retired items are not. Everyone who may read the project may export it.
3. **Modes.** Epics and work packages; work packages only, attached to an existing epic whose key the user
   types per ticked group; epics only.
4. **Epics.** One epic per ticked group and phase, named "Phase - Group". Sub-groups get no epic; the path of
   each item is written into its description.
5. **Issues.** One issue per work package and phase allocation, never a subtask. The issue type is chosen per
   export, Task by default. A work package allocated to several phases becomes one issue per phase, with the
   phase added to the title; a work package in one phase keeps its plain title.
6. **Estimate.** The original estimate of an issue is the expected effort allocated to that phase.
   Contingency and commercial buffer are never exported (D-020). Epics carry no estimate.
7. **Complete allocation required.** The export is refused, with a list of the work packages to correct,
   while any selected work package has expected effort that is not allocated to a phase. Hours in Jira then
   always equal the hours in the application.
8. **Labels.** Tags, discipline and phase become Jira labels, with spaces replaced by hyphens and a prefix for
   discipline and phase. Every issue also carries a label with the stable work-package ID; the issues of one
   split work package share it. The label prefix is a fixed neutral value that does not depend on the visible
   brand, so a later rename cannot break matching.
9. **Duplicates.** The instruction text tells Rovo to search for existing items with the same ID label and
   phase, to stop, and to ask the user about each one. Existing Jira items are never updated or deleted.
10. **Jira project.** The package names none. The instructions tell Rovo to ask the user.
11. **Logged effort, later.** A separate later ticket may read a file of logged hours from Jira, match by the
    ID label, sum per work package, show a preview and write the result as recorded actual effort through the
    existing write protocol (ADR-090). That ticket must amend ADR-090 decision 1, which today allows only a
    total entered by a person. It is not built now; decision 8 exists so that it stays possible.
    Decided on 2026-11-29 in D-201 / [ADR-105](ADR-105-logged-effort-from-jira.md).

## Approved details (2026-11-28, #744)

The owner approved these after three Rovo trials with hand-made packages (trial 3: thinking mode, two report tables).
They refine decisions 2 to 9 for the mode "epics and work packages".

- **Selection.** The dialog lists the project's groups as a tree with tick boxes. The single root group stands for the
  project itself: it is not tickable, and work packages directly under it ("top level", docs/07) are outside any group,
  not exportable in this version, and counted in a note. A ticked group includes every active work package below it at
  any depth; a ticked group inside another ticked group is already included by the outer one (shown ticked and
  disabled). Retired items never appear. The current working state is used, not a baseline and not the workspace filter.
- **Epics.** One epic per ticked group and phase that has at least one exported task in that group, named
  `<Phase> - <Group>`, all epics first (ticked groups in tree order, phases in plan order). Epic description: "All
  `<Phase>` work of the group `<Group>`." followed by the fact lines below.
- **Tasks.** Work type `Task`. One task per work package and phase allocation, in tree order then phase order. A
  work package in several phases gets ` (<Phase>)` appended to its title; in one phase it keeps its plain title.
  Allocations of zero hours yield no task.
- **Estimate.** Only allocations whose target is an expected-effort target count; contingency or commercial buffer
  allocated to phases is ignored and never reaches task hours. `Estimate Hours` is the expected effort allocated to that phase as an exact decimal without trailing
  zeros; `Original Estimate` is the same value in whole seconds (half-up), kept in the CSV block, which Rovo ignores. The hours of all tasks
  add up exactly to the expected effort of the exported work packages.
- **Description layout**, one fact per line, the item's own description first (line breaks kept):
  `<description>`, empty line, `Group: <path from the ticked group down, " > ">`, `Phase: <phase>`,
  `Part: <i> of <n> (whole work package: <hours> h)` only when split, `Source: <brand> export`.
- **Labels.** Each tag, `discipline-<value>`, `phase-<name>`; `wpid-<work package id>` on tasks (shared by all tasks
  of a work package), `grpid-<group id>` on epics, and one run label `wpexport-<UTC time, yyyymmddThhmmssZ>` on every
  item of the export. Rule: whitespace runs and every character other than letter, digit, `-`, `_` or `.` become one
  hyphen; hyphen runs collapse; leading and trailing hyphens go; at most 255 characters; empty labels and duplicates
  are dropped. The prefixes are fixed neutral values, not the brand.
- **Refusals and notices** before any download: refused while a selected work package has expected effort not
  allocated exactly to phases (today only configured calculators allow that, their allocation target being optional);
  refused while any resulting title exceeds 255 characters; refused while two distinct exported phases produce the
  same phase label (compared ignoring case, for example `Test / QA` and `Test QA`, or two phases both named `Design`),
  listing the phases and their label: the phase label carries Rovo's duplicate check, so the export does not invent a
  disambiguating suffix that would change when a phase is renamed; work packages without an active estimate or with zero
  expected effort are listed as "not exported: no estimate". The dialog shows the totals: epics, tasks, hours.
- **Package.** **Copy instructions** and **Download instructions** (`.md`, named
  `<file prefix>-jira-<project code>-<UTC stamp>.md`); no separate data file since #753. The CSV block: UTF-8 without byte-order mark, LF line ends, header
  `Work item ID, Parent, Work type, Summary, Description, Original Estimate, Estimate Hours` plus one `Labels` column
  per label of the longest row, RFC 4180 quoting only where needed, a cell a spreadsheet would read as a formula
  (`=`, `+`, `-`, `@` after leading whitespace) prefixed with `'`. The instructions embed the CSV in a fenced
  block longer than any backtick run in the data. The instructions tell Rovo to leave out a single leading `'` before
  `=`, `+`, `-`, `@` or a space in Summary and Description, since it was added only for spreadsheet safety.
- **Instruction text** (trial 3): first line tells the person to switch Rovo to **Thinking** mode; ask for the Jira
  space; duplicates by ID label plus phase label, stop and ask per item, never update or delete; copy texts exactly
  and keep line breaks; skip rather than repair; set no other fields; the mandatory import report as Rovo's last
  message (table "Not imported (NOK)" with reasons, table "Imported (OK)" with Jira keys, totals against the row count
  and hours of the file). The dialog repeats the Thinking-mode hint.
- **No write, no record.** The export runs in one read-only transaction: no revision, change set, audit event or export
  record. A successful export leaves no diagnosis-log event either (route or download); a failed request is logged
  without the project.
- **Code.** Mapping, CSV and instruction text: `src/domain/jira-export/` (pure, unit tests with the trial-3
  fixture); service and route `POST /api/projects/[projectId]/export/jira` with body `{ "groups": [<ids>] }`, at most
  1,000 ids (read access, Viewer included; POST only because a URL cannot carry a large selection; it writes nothing).
  It passes the same-origin JSON request guard and, signed in, the session check, but needs no local actor so View
  mode can export; it is the one entry of `READ_ONLY_POST_ROUTES` in the route-access tests.

## Modes and work type (#745, 2026-11-28)

Details of decisions 3 and 5 as built in #745. The Rovo instructions keep the trial-3 wording for "epics and work
packages" with Task; the other modes change only the lines on row order, parents, estimates and the totals Rovo reports.

- **Dialog.** "Create in Jira" offers the three modes as radio buttons, "Work type of work packages" offers Task
  (default) and Story; the work type is hidden for epics only. The request body adds `mode`
  (`epics-and-tasks` | `existing-epics` | `epics-only`), `issueType` (`Task` | `Story`) and `epicKeys` (ticked group id
  to typed key, at most 1,000); all default to the #744 behaviour.
- **Existing epics.** One key per ticked (outermost) group, also for a group without exported tasks. A key must look
  like a Jira key: a capital letter, then capital letters, digits or underscores, a hyphen and a number without leading
  zero (`ABC-123`), at most 100 characters, checked on the full trimmed value (a longer value is sent cut and marked, so it stays malformed); surrounding spaces are removed and letters capitalised. A missing or malformed key refuses the export
  (refusal `epicKeys`, per group with `missing` or `malformed`); the dialog shows the message at the field after the field
  is left or a blocked Copy or Download, which also focuses the first such field.
  Every task of the group, whatever its phase, gets the key as `Parent`; no epic rows. Phase label and description
  are unchanged. The instructions list the keys that are the parent of at least one row (a ticked group without exported tasks still
  needs a key but is not reported) and tell Rovo to check them first and to skip and report every task
  whose parent is not found or not an epic, never to create one without its parent. Keys are not stored.
- **Epics only.** The epics of the default mode and no task rows. Refusals for unallocated effort and phase-label
  clashes apply (the epics follow the phases of the work below them); task titles are not checked, as no task is
  written. Totals: epics, 0 tasks, 0 hours.
- **Work type.** Story replaces Task in every work-package row and in the instruction lines that name the type
  ("Stories created", "the story's Original estimate"); the rule to skip, not substitute, a missing type stays.
- **Totals in the instructions.** Every mode states the row count. Epics and work packages: epics and tasks created,
  sum of estimates against the file's hours. Existing epics: the file's task count, the number of existing epics that receive a task and
  "no new epics", and the hours. Epics only: the file's epic count and "no tasks".

## Consequences

- The export is a read-only view of project data: no schema change, no project write and no new service.
- Splitting by phase means one work package can be several Jira issues. Anyone comparing Jira with the
  application counts work packages by the ID label, not by issue.
- Rovo is an AI assistant and its behaviour can change. The closing summary that the instructions demand (counts and
  total hours) keeps the result checkable. Without Rovo there is no export route (amended 2026-11-28, #753).
- Updating Jira after an estimate changes is out of scope. A changed work package is corrected in Jira by hand.

## Amendment 2026-11-28 — Rovo only (#753)

Owner decision after the first real test of #744. The Rovo route created every epic and task correctly. Jira's CSV
importer could not link tasks to their epics from the file: every task failed with "doesn't have a valid Parent
selection", because the importer assigns its own IDs and the owner's Jira offers no mapping for the file's
`Work item ID`. A two-step import with epic keys was offered and declined.

- The export is Rovo only. The dialog offers **Copy instructions** and **Download instructions** (`.md`) with the
  Thinking-mode hint; it no longer offers a data file download or names the importer.
- The instructions keep the data as one CSV block with the same header; nothing in them refers to the importer.
  Neither the client nor the route produces a separate CSV file.
- Decision 1 and the Consequences above are amended accordingly. Making the importer work stays out of scope
  (superseded by the amendment for #757 below).

## Amendment 2026-11-28 — two-step importer route (#757)

Owner test in Jira Cloud (Playground project) on 2026-11-28: a tasks file whose Parent column holds an existing epic's
key validates and the tasks land under that epic (mapping: Summary, Work type → Issue Type, Parent → Parent,
Description, Original Estimate, Labels; "Map field value" unticked; UTF-8, comma delimiter). The importer reads
Original Estimate in a unit 60 times smaller than seconds (5400 → 1 minute; 324000 → 1 hour 30 minutes; 432000 →
2 hours; 2052000 → "1 day, 1 hour, 30 minutes" at Jira's 8-hour day) and refuses text such as `1h 30m`.

- **Route.** The dialog offers "Hand over with": Rovo instructions (default, unchanged) or Jira importer (CSV files).
  Decision 1 ("Rovo is the only route") is amended: the importer route is the second route.
- **Files.** One pure mapping (`src/domain/jira-export/`): both files come from the same rows as the Rovo data block,
  with the same summaries, descriptions, labels and run label. Epics file: `Work type, Summary, Description` plus
  `Labels` columns, no Parent. Tasks file: `Parent, Work type, Summary, Description, Original Estimate` plus `Labels`
  columns. Header names are those of the Rovo data block. Neither file has a row number or issue id column; Parent is
  always a Jira key. Quoting and the spreadsheet-safety `'` follow the Rovo data block; the importer keeps that `'`.
- **Epic keys.** Mode "epics and work packages": after loading the epics file the user types the key of each new
  epic, listed by name; the tasks file is withheld, naming the epics without a valid-looking key, until every epic
  has one (same key rule as #745). The response identifies an epic by `<group id>/<phase id>`; the keys never leave
  the dialog. Mode "existing epics" gives the tasks file only, its Parent being the group's key;
  mode "epics only" gives the epics file only. Keys are never stored.
- **Original Estimate.** The tasks file writes hours × 216000 (hours × 3600 × 60), computed from the exact decimal
  hours and rounded half-up to a whole number; epics carry none. Because this unit was observed in one Jira, the
  dialog and the manual tell the reader to check one task's estimate after the first import (expected: the dialog's
  hours; Jira shows 8 hours as "1 day"); the dialog lists every task with its hours (the first three, then all) so
  that one imported task can be compared. The Rovo data block is unchanged (Original Estimate in seconds, Rovo reads
  Estimate Hours).
- **One response for both files.** The response carries the epics file and the task rows (`importer.taskRows`). When
  the epics file is downloaded the dialog keeps that response in memory and makes the tasks file from it with the pure
  `jiraImporterTasks` and the typed keys, with no second request. A project change between the two downloads therefore
  cannot reach the tasks file, and both files carry one run label and file stamp. Changing the ticks, mode or work type
  asks for the epics file again; closing the dialog drops the held response (nothing is stored).
- **Limits.** No duplicate check on this route (loading a file twice creates everything twice). Nothing is written to
  the project, no Jira credentials, no outside call, no diagnosis record of a successful export.

## Amendment 2026-12-09 — Export and Epic ticks (D-224, #1040)

Owner decision in the design interview of 2026-12-09 (#1035). Review feedback: the outermost ticked group became the
epic for every department alike (software wants deeper epics than hardware), and work packages beside a ticked group
were left out without a notice.

- **Two ticks per group.** **Export** includes the group and everything below it, as decision 2 described the tick (a
  group below an exported group is shown ticked and disabled, "included with the group above"). **Epic** makes the
  group an epic. Both are native checkboxes with the visible words "Export" and "Epic" and the group title in their
  accessible names. The request body adds `epics` (Epic group ids, at most 1,000); without it the outermost exported
  groups are the Epic groups. The dialog starts each exported group's Epic tick from that default and keeps the
  person's own Epic choices.
- **Nearest Epic group.** Each exported work package goes under the nearest Epic group above it, which may lie above
  the exported group. A nested Epic group takes its own work packages. Decision 4 and the epic rule of "Approved
  details" now read: one epic per Epic group and phase that has at least one exported task under that Epic group,
  named `<Phase> - <Epic group>`, epics in tree order of their groups, then phases in plan order. Epics stay flat; no
  sub-tasks, no Jira levels above Epic. The task description keeps `Group: <path from the exported group down>`.
- **Existing epics.** One key per Epic group in play: an Epic group inside the export, or the nearest Epic group above
  an exported group. Every task under that Epic group gets its key as `Parent`. The rest of "Modes and work type" is
  unchanged. Epics only: the epics of the Epic groups, no task rows.
- **Nothing dropped silently.** A work package of the export without an Epic group above it is not exported and is
  listed with the reason "no Epic group above" and a count, next to the "no estimate" list. Its hours are not checked
  for allocation and do not count in the totals.
- **Same package by default.** With the default Epic ticks the rows, labels, descriptions, Rovo instructions and
  importer files are byte-identical to the earlier package (regression test against the trial-3 fixture).
- **Collapsible list.** Each group with sub-groups has a disclosure button (`aria-expanded`), and the list has
  **Expand all** and **Collapse all**. The list opens with the top-level groups only, so a project with 258 groups
  stays usable; a collapsed group says how many groups inside it are ticked. The MS Project export dialog uses the same
  list without the Epic tick.
