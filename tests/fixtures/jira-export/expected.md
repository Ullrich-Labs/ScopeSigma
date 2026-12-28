> **For the person pasting this:** switch Rovo to **Thinking** mode before you paste. Auto mode is unreliable for this import.

# ScopeSigma export for Jira: instructions for Rovo

You are importing a ScopeSigma export into Jira. Follow these steps exactly.

## Before you create anything

1. Ask me which Jira space (project) to use. Create everything in that one space.
2. Look in that space for existing work items that carry any `wpid-...` or `grpid-...` label found in the data below.
   A likely duplicate is an existing work item with the same `wpid-...` or `grpid-...` label AND the same `phase-...` label as a row.
3. If you find likely duplicates, stop and show me the list. Then go through them one at a time and ask me:
   skip this row, or create it anyway. Never update or delete an existing work item.

## Creating the work items

The data is the CSV block at the end. Each row is exactly one work item. There are 11 rows.

- Create the rows in order. Epics come first.
- `Work type`: create the row as exactly that type. Never create subtasks. If the space does not have that type,
  skip the row; never substitute another type.
- `Summary`: copy the text exactly. Do not reword, shorten, translate or correct it.
- `Description`: copy the text exactly and keep every line break, so that each line of the description
  is its own line in Jira and the empty line stays empty. Do not merge lines, reword or add formatting.
  If Jira does not accept the text as it is, skip the row.
- A `Summary` or `Description` that starts with a single `'` before `=`, `+`, `-`, `@` or a space: leave out that one `'`; it was added only for spreadsheet safety.
- `Parent`: either a number or a Jira key.
  A number is the `Work item ID` of an epic row in this file; set that epic as the parent.
  A Jira key (such as ABC-123) is an epic that already exists in Jira; set it as the parent.
  If the parent cannot be found, or its own row was skipped, skip the row. Never create a task without its parent.
  `Work item ID` is only a row number in this file; do not store it in Jira.
- `Estimate Hours`: set the task's Original estimate to this many hours (9.5 means 9 hours 30 minutes).
  0 means: set no estimate. Ignore the `Original Estimate` column; it holds the same value in seconds.
  Epics get no estimate.
- `Labels`: add every non-empty value from all `Labels` columns as a label, spelled exactly as given.
- Set no other fields. No assignee, no due date, no sprint, no priority change.
- If a row cannot be created exactly as described, do not improvise and do not ask me how to repair it.
  Skip it and continue with the next row.

## Import report (mandatory)

Your last message must be the import report. Give it without being asked, even when everything worked.
Every one of the 11 rows appears in exactly one of the two tables. Use exactly this structure:

**1. Not imported (NOK)** comes first. Columns: Row, Summary, Reason.
Reason says what prevented the import, for example "skipped as duplicate of ABC-12 on my instruction"
or "work type does not exist in this space". If every row was imported, write "None" instead of the table.

**2. Imported (OK)** comes second. Columns: Row, Jira key, Work type, Summary, Parent epic key, Original estimate.

**3. Totals.** One line each:
- Rows in the file: 11. Imported: <n>. Not imported: <n>.
- Epics created: <n>. Tasks created: <n>.
- Sum of Original estimates of the created tasks: <n> hours. The file holds 53.75 hours in total.

## Data

```csv
Work item ID,Parent,Work type,Summary,Description,Original Estimate,Estimate Hours,Labels,Labels,Labels,Labels,Labels,Labels
1,,Epic,Design - Packaging,"All Design work of the group Packaging.

Group: Packaging
Phase: Design
Source: ScopeSigma export",,,phase-Design,grpid-<Packaging>,wpexport-20261128T140509Z,,,
2,,Epic,Build - Packaging,"All Build work of the group Packaging.

Group: Packaging
Phase: Build
Source: ScopeSigma export",,,phase-Build,grpid-<Packaging>,wpexport-20261128T140509Z,,,
3,,Epic,Site commissioning - Packaging,"All Site commissioning work of the group Packaging.

Group: Packaging
Phase: Site commissioning
Source: ScopeSigma export",,,phase-Site-commissioning,grpid-<Packaging>,wpexport-20261128T140509Z,,,
4,,Epic,Build - Palletising,"All Build work of the group Palletising.

Group: Palletising
Phase: Build
Source: ScopeSigma export",,,phase-Build,grpid-<Palletising>,wpexport-20261128T140509Z,,,
5,1,Task,"Carton feeder, ""type A"" – Größe 2","Design the feeder.
Include the guarding.

Group: Packaging
Phase: Design
Source: ScopeSigma export",44100,12.25,Safety-SIL,discipline-Mechanical,phase-Design,wpid-<Carton_feeder_type_A_Gr_e_2>,wpexport-20261128T140509Z,
6,1,Task,Glue unit (Design),"Select and integrate the hot-melt glue unit.

Group: Packaging > Sealing > Glue unit
Phase: Design
Part: 1 of 2 (whole work package: 24 h)
Source: ScopeSigma export",21600,6,Motion-Control,discipline-Mechanical,phase-Design,wpid-<Glue_unit>,wpexport-20261128T140509Z,
7,2,Task,Glue unit (Build),"Select and integrate the hot-melt glue unit.

Group: Packaging > Sealing > Glue unit
Phase: Build
Part: 2 of 2 (whole work package: 24 h)
Source: ScopeSigma export",64800,18,Motion-Control,discipline-Mechanical,phase-Build,wpid-<Glue_unit>,wpexport-20261128T140509Z,
8,1,Task,'+Label printer =integration (Design),"Group: Packaging
Phase: Design
Part: 1 of 3 (whole work package: 10 h)
Source: ScopeSigma export",12000,3.333334,Motion-Control,Safety-SIL,discipline-Controls-Software,phase-Design,wpid-<_Label_printer_integration>,wpexport-20261128T140509Z
9,2,Task,'+Label printer =integration (Build),"Group: Packaging
Phase: Build
Part: 2 of 3 (whole work package: 10 h)
Source: ScopeSigma export",12000,3.333333,Motion-Control,Safety-SIL,discipline-Controls-Software,phase-Build,wpid-<_Label_printer_integration>,wpexport-20261128T140509Z
10,3,Task,'+Label printer =integration (Site commissioning),"Group: Packaging
Phase: Site commissioning
Part: 3 of 3 (whole work package: 10 h)
Source: ScopeSigma export",12000,3.333333,Motion-Control,Safety-SIL,discipline-Controls-Software,phase-Site-commissioning,wpid-<_Label_printer_integration>,wpexport-20261128T140509Z
11,4,Task,Pallet wrapper,"Group: Palletising
Phase: Build
Source: ScopeSigma export",27000,7.5,discipline-Mechanical,phase-Build,wpid-<Pallet_wrapper>,wpexport-20261128T140509Z,,
```
