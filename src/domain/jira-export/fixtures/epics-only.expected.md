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

The data is the CSV block at the end. Each row is exactly one work item. There are 2 rows.

- Create the rows in order. Every row is an epic; the file holds no tasks.
- `Work type`: create the row as exactly that type. Never create subtasks. If the space does not have that type,
  skip the row; never substitute another type.
- `Summary`: copy the text exactly. Do not reword, shorten, translate or correct it.
- `Description`: copy the text exactly and keep every line break, so that each line of the description
  is its own line in Jira and the empty line stays empty. Do not merge lines, reword or add formatting.
  If Jira does not accept the text as it is, skip the row.
- A `Summary` or `Description` that starts with a single `'` before `=`, `+`, `-`, `@` or a space: leave out that one `'`; it was added only for spreadsheet safety.
- `Parent`: empty in every row; epics get no parent.
  `Work item ID` is only a row number in this file; do not store it in Jira.
- `Original Estimate` and `Estimate Hours` are empty: epics get no estimate.
- `Labels`: add every non-empty value from all `Labels` columns as a label, spelled exactly as given.
- Set no other fields. No assignee, no due date, no sprint, no priority change.
- If a row cannot be created exactly as described, do not improvise and do not ask me how to repair it.
  Skip it and continue with the next row.

## Import report (mandatory)

Your last message must be the import report. Give it without being asked, even when everything worked.
Every one of the 2 rows appears in exactly one of the two tables. Use exactly this structure:

**1. Not imported (NOK)** comes first. Columns: Row, Summary, Reason.
Reason says what prevented the import, for example "skipped as duplicate of ABC-12 on my instruction"
or "work type does not exist in this space". If every row was imported, write "None" instead of the table.

**2. Imported (OK)** comes second. Columns: Row, Jira key, Work type, Summary.

**3. Totals.** One line each:
- Rows in the file: 2. Imported: <n>. Not imported: <n>.
- Epics created: <n>. The file holds 2 epics and no tasks.

## Data

```csv
Work item ID,Parent,Work type,Summary,Description,Original Estimate,Estimate Hours,Labels,Labels,Labels
1,,Epic,Design - Packaging,"All Design work of the group Packaging.

Group: Packaging
Phase: Design
Source: ScopeSigma export",,,phase-Design,grpid-019ab3f0-1000-7a01-8000-00000000a004,wpexport-20261128T121100Z
2,,Epic,Build - Packaging,"All Build work of the group Packaging.

Group: Packaging
Phase: Build
Source: ScopeSigma export",,,phase-Build,grpid-019ab3f0-1000-7a01-8000-00000000a004,wpexport-20261128T121100Z
```
