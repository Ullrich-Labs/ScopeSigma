# Export to MS Project: guide for project managers

This guide takes a ScopeΣ project into an MS Project desktop file. It also shows how to
export again later without disturbing your own scheduling in MS Project
(D-215 / [ADR-113](../adr/ADR-113-ms-project-export-with-merge-key.md)). The same guide is in the
manual library as a printable [Export to MS Project manual](../manuals/ms-project-export.html)
([PDF](../manuals/ms-project-export.pdf)).

## What the export does

ScopeΣ does not connect to MS Project. It downloads one Excel file (`.xlsx`). The MS Project
Import Wizard reads it through a saved **import map**.

| Column in the file | Meaning |
|---|---|
| Outline Level | 1 for the top level of the project, 2 inside a group, and so on |
| Name | Title of the group or work package |
| ScopeSigma code | The item's code in ScopeΣ |
| Department/Expertise, Contract type | Work packages only |
| Phase | The phases of the work package's expected effort, as text, for example "Design, Build" |
| Work | Expected hours of the work package. Contingency and commercial buffer are not included |
| Start, Finish | Earliest start and latest finish of those phases. Empty when the phases have no dates |
| Actual Work | Recorded actual hours |
| % Complete | Completion from the Progress view |
| ScopeSigma ID | The item's permanent ID. MS Project uses it to recognise the task on later imports |
| Status | "Active", or "Removed in ScopeSigma" for an item removed in ScopeΣ |

Groups become summary tasks. Only their name, code, ID and status are filled; MS Project
adds up their work and dates. Items removed in ScopeΣ stay in the file with the status
"Removed in ScopeSigma", so a later import never loses a task you have scheduled.

The export changes nothing in the project and keeps no record of the export. It uses the
current saved state, not a baseline and not the grid filter. Everyone who can open the
project may export, Viewers included.

## Download the file

1. Open **Export ▾** in Scope or Estimates and choose **Export to MS Project…**.
2. Keep **Whole project** or choose **Ticked groups** and tick the groups. A ticked group
   includes everything inside it. Its parent groups are added as summary tasks so outline
   levels stay the same in every export. Work packages outside any group are exported only
   with the whole project. The list opens with the top-level groups: click the arrow before a
   group, or **Expand all**, to show the groups inside it.
3. Check the totals and click **Download for MS Project (.xlsx)**.

## One-time setup in MS Project

1. **File › Options › Schedule:** set **Work is entered in** to **Hours**. The Work and
   Actual Work columns are hours.
2. **File › Options › Trust Center › Trust Center Settings › Legacy Formats:** choose
   **Allow loading files with legacy or non-default file formats**. Without it, MS Project
   refuses to open Excel files.

## First import: map "ScopeSigma first import"

Use this map once, to create the MS Project file.

1. **File › Open**, set the file type to **Excel Workbook**, and open the downloaded file.
2. In the Import Wizard choose **New map**, then **As a new project**. Tick **Tasks** and
   **Import includes headers**. Select the source worksheet **Tasks**.
3. Map the columns:

   | From | To |
   |---|---|
   | Outline Level | Outline Level |
   | Name | Name |
   | ScopeSigma code | Text28 |
   | Department/Expertise | Text27 |
   | Contract type | Text26 |
   | Phase | Text25 |
   | Work | Work |
   | Start | Start |
   | Finish | Finish |
   | Actual Work | Actual Work |
   | % Complete | % Complete |
   | ScopeSigma ID | Text30 |
   | Status | Text29 |

4. Click **Save Map**, name it **ScopeSigma first import**, then **Finish**.

Dates reach MS Project's Start and Finish only in this first import, and only for work
packages whose phases have dates. From then on MS Project owns the schedule: links,
resources, constraints and dates.

## Every later export: map "ScopeSigma merge"

1. Open your MS Project file. Then **File › Open** the new export file.
2. In the Import Wizard choose **New map** (the first time) or the saved
   **ScopeSigma merge** map, then **Merge the data into the active project**. Tick **Tasks**
   and **Import includes headers**. Select the source worksheet **Tasks**.
3. Map the columns as in the first import, with these differences:
   - Leave **Outline Level** unmapped, so your indenting is kept.
   - Map **Start** to **Date1** and **Finish** to **Date2**, never to Start and Finish.
   - Select the **ScopeSigma ID** row (mapped to Text30) and click **Set Merge Key**.
4. The first time, click **Save Map** and name it **ScopeSigma merge**. Then **Finish**.

What happens on a merge:

- **Tasks with a matching ScopeSigma ID:** only the mapped fields change: name, work,
  actual work, % complete and the text fields. Start and Finish stay as you scheduled them.
- **New items** (no matching ID) are added at the bottom. Move each one under its group
  once. Its ScopeΣ dates are in Date1 and Date2 if you want to use them.
- **Tasks you created in MS Project** have no ScopeSigma ID and are never touched.
- **Items removed in ScopeΣ** show "Removed in ScopeSigma" in Text29. Filter on Text29
  and **inactivate** them (Task › Inactivate) rather than delete them: they stay in every
  export, so a task deleted in MS Project comes back as a new task at the bottom on each merge.

## Good to know

- Setting Start in the first import gives auto-scheduled tasks a "Start No Earlier Than"
  constraint. Change the constraint in MS Project if you link the tasks instead.
- ScopeΣ exports % Complete with its decimals (for example 37.5). MS Project stores whole
  percents and rounds the value on import.
- MS Project calculates % Complete and Actual Work from each other. If the two disagree,
  MS Project keeps the value imported last.
- A VBA macro that places new tasks under their group directly is not available.
- Importing from MS Project back into ScopeΣ, Project for the web, resources and
  dependencies are not part of the export.
