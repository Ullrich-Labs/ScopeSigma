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

The data is the CSV block at the end. Each row is exactly one work item. There are 5 rows.

- Create the rows in order. The file holds no epics; every row is a story under an epic that already exists.
- `Work type`: create the row as exactly that type. Never create subtasks. If the space does not have that type,
  skip the row; never substitute another type.
- `Summary`: copy the text exactly. Do not reword, shorten, translate or correct it.
- `Description`: copy the text exactly and keep every line break, so that each line of the description
  is its own line in Jira and the empty line stays empty. Do not merge lines, reword or add formatting.
  If Jira does not accept the text as it is, skip the row.
- A `Summary` or `Description` that starts with a single `'` before `=`, `+`, `-`, `@` or a space: leave out that one `'`; it was added only for spreadsheet safety.
- `Parent`: the Jira key (such as ABC-123) of an epic that already exists in this space; set it as the parent.
  Before you create anything, check that each of these keys is an existing epic in the space: DEMO-12.
  If a parent cannot be found or is not an epic, skip every row with that parent and report each one. Never create a story without its parent.
  `Work item ID` is only a row number in this file; do not store it in Jira.
- `Estimate Hours`: set the story's Original estimate to this many hours (9.5 means 9 hours 30 minutes).
  0 means: set no estimate. Ignore the `Original Estimate` column; it holds the same value in seconds.
  Epics get no estimate.
- `Labels`: add every non-empty value from all `Labels` columns as a label, spelled exactly as given.
- Set no other fields. No assignee, no due date, no sprint, no priority change.
- If a row cannot be created exactly as described, do not improvise and do not ask me how to repair it.
  Skip it and continue with the next row.

## Import report (mandatory)

Your last message must be the import report. Give it without being asked, even when everything worked.
Every one of the 5 rows appears in exactly one of the two tables. Use exactly this structure:

**1. Not imported (NOK)** comes first. Columns: Row, Summary, Reason.
Reason says what prevented the import, for example "skipped as duplicate of ABC-12 on my instruction"
or "work type does not exist in this space". If every row was imported, write "None" instead of the table.

**2. Imported (OK)** comes second. Columns: Row, Jira key, Work type, Summary, Parent epic key, Original estimate.

**3. Totals.** One line each:
- Rows in the file: 5. Imported: <n>. Not imported: <n>.
- Stories created: <n>. The file holds 5 stories under 1 existing epic and no new epics.
- Sum of Original estimates of the created stories: <n> hours. The file holds 53.5 hours in total.

## Data

```csv
Work item ID,Parent,Work type,Summary,Description,Original Estimate,Estimate Hours,Labels,Labels,Labels,Labels,Labels
1,DEMO-12,Story,Carton feeder design,"Design the carton feeder and its guarding.

Group: Packaging
Phase: Design
Source: ScopeSigma export",43200,12,Safety,discipline-Mechanical,phase-Design,wpid-019ab3f0-2000-7b02-8000-00000000d001,wpexport-20261128T121100Z
2,DEMO-12,Story,Glue unit (Design),"Select and integrate the hot-melt glue unit.

Group: Packaging > Sealing > Glue unit
Phase: Design
Part: 1 of 2 (whole work package: 24 h)
Source: ScopeSigma export",21600,6,Motion-Control,discipline-Mechanical,phase-Design,wpid-019ab3f0-2000-7b02-8000-00000000d002,wpexport-20261128T121100Z
3,DEMO-12,Story,Glue unit (Build),"Select and integrate the hot-melt glue unit.

Group: Packaging > Sealing > Glue unit
Phase: Build
Part: 2 of 2 (whole work package: 24 h)
Source: ScopeSigma export",64800,18,Motion-Control,discipline-Mechanical,phase-Build,wpid-019ab3f0-2000-7b02-8000-00000000d002,wpexport-20261128T121100Z
4,DEMO-12,Story,Label printer integration,"Connect the label printer to the line controller.

Group: Packaging
Phase: Build
Source: ScopeSigma export",34200,9.5,Operator-Interface,discipline-Software,phase-Build,wpid-019ab3f0-2000-7b02-8000-00000000d003,wpexport-20261128T121100Z
5,DEMO-12,Story,Carton magazine,"Build the carton magazine.

Group: Packaging
Phase: Build
Source: ScopeSigma export",28800,8,discipline-Mechanical,phase-Build,wpid-019ab3f0-2000-7b02-8000-00000000d004,wpexport-20261128T121100Z,
```
