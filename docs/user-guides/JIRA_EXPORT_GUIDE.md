# Export to Jira: guide for project managers

This guide takes you from a ScopeΣ project to checked epics and tasks in Jira Cloud. It is
also published for printing in the [manual library](../manuals/index.html):

- [Export to Jira (HTML, works offline)](../manuals/jira-export.html)
- [Export to Jira (PDF, A4)](../manuals/jira-export.pdf)

Every screenshot shows an invented demo project.

## What the export does

ScopeΣ does not connect to Jira. It prepares one **instruction text** with the data
inside. You paste it into **Rovo**, the AI assistant in Jira, and Rovo creates the items.
Without Rovo, the same export can be loaded with Jira's own CSV importer in two steps; see
"Without Rovo: Jira's importer" below.

| In Jira you get | From ScopeΣ |
|---|---|
| One **epic** per Epic group and phase, named "Design - Packaging" | Each group ticked **Epic**, for every phase that has exported work under it |
| One **task** per work package and phase | A work package in one phase keeps its title; one spread over several phases becomes one task per phase, with the phase added: "Glue unit (Design)", "Glue unit (Build)" |
| **Original estimate** on each task | The expected effort allocated to that phase. Contingency and commercial buffer are never exported. Epics carry no estimate |
| **Description** | The work package's description, then its group path, its phase and, for a split work package, "Part: 1 of 2 (whole work package: 24 h)" |
| **Labels** | Tags, `discipline-…`, `phase-…`, one ID label per work package (`wpid-…`) or group (`grpid-…`), and one run label (`wpexport-…`) on every item of the export |

Each group has two ticks: **Export** includes the group and everything inside it, **Epic**
makes the group an epic. A task belongs to the epic of the **nearest Epic group above it**.
A group you tick Export starts as an Epic group, so by default each ticked group becomes the
epic of all its work, as before. Tick Epic on a sub-group to give it epics of its own, for
example deeper epics for software than for hardware. Epics stay flat in Jira: there are no
epics inside epics and no sub-tasks. Each task's description shows its group path, for example
"Group: Packaging > Sealing > Glue unit". Spaces and special characters in labels become
hyphens: the tag "Motion Control" arrives as `Motion-Control`.

What the export never does:

- It stores no Jira login, calls no outside service and keeps no record of the export.
- It changes nothing in the project. It uses the current working state, not a baseline and
  not the filter you have set in the grid.
- It never updates or deletes Jira items. A change after the export is corrected in Jira by hand
  (see "What an export leaves out" below).

## Before you start

- **Who may export:** everyone who can open the project, Viewers included. It works in
  **Viewing**; you do not need to switch to Editing or set your name.
- **In Jira** you need Rovo (or Jira's CSV importer, see "Without Rovo: Jira's importer"), a space to create the items in, and permission to create
  work items there. The work types the space needs depend on the mode (see "Choose what to create"):
  **Epics and work packages** needs **Epic** and **Task** (or **Story**, if you choose it);
  **work packages under existing epics** needs only **Task** or **Story**; **epics only** needs only **Epic**.
- Retired items are never exported. Work packages directly under the project, outside any
  group, cannot be exported yet; the dialog tells you how many there are. Move them into a
  group if they must go to Jira.

## 1. Open the dialog

In **Scope** or **Estimates**, open **Export ▾** and choose **Export to Jira…**.

![The Scope tab with the Export menu open: Project file, Export to Jira… and Export to MS Project….](../promotion/2026-11/manual/img/pm-23-jira-menu.jpg)

## 2. Tick the groups: Export and Epic

The list opens with the top-level groups. Click the arrow before a group to show the groups
inside it, or use **Expand all** and **Collapse all**. A collapsed group says how many ticked
groups it holds ("1 ticked group inside"); collapsing never changes a tick.

1. Tick **Export** on each group you want to hand over. Every active work package below it is
   included, at any depth. Groups inside it show Export ticked and greyed, with "included with
   the group above". The number beside each group counts its active work packages.
2. Check the **Epic** ticks. A group you tick Export starts with Epic ticked. Each work package
   goes under the nearest Epic group above it:
   - Tick **Epic** on a sub-group to give its work packages their own epics, for example
     "Design - Sealing" inside the group Packaging.
   - Untick **Epic** on the outer group only if every work package sits under a deeper Epic
     group. Work packages with no Epic group above them are **not exported** and listed as
     "Not exported: no Epic group above".

Both ticks have words beside them, and both work with the keyboard (Tab, then Space).

![The Export to Jira dialog with two groups ticked, the totals and the run label in the footer.](../promotion/2026-11/manual/img/pm-24-jira-totals.jpg)

### Choose what to create

Above the groups, **Create in Jira** offers three modes:

| Mode | What Rovo creates |
|---|---|
| **Epics and work packages** (default) | One epic per Epic group and phase, and the tasks below them, as described above |
| **Work packages under existing epics** | Only tasks. You type the key of an epic that already exists in Jira for each Epic group, for example `ABC-123`. Every task under that Epic group, whatever its phase, goes under that epic; the phase stays visible as a `phase-…` label and in the description. No epics are created |
| **Epics only** | Only the phase epics, one per Epic group and phase with work in it. No tasks. The export is still refused while expected effort is not fully allocated to phases, because the epics follow the phases of the work below them |

**Work type of work packages** sets the type of every work-package row: **Task** (default)
or **Story**. Epics stay epics. If the Jira space has no such work type, Rovo skips those
rows and reports them; it never substitutes another type. The choice is hidden for epics only.

For **existing epics**, a field "Epic key for <group>" appears per Epic group. A key is the
space key (at least two characters, as in Jira), a hyphen and the number (`ABC-123`; small
letters are turned into capitals; `A-1` is refused). The
package buttons stay greyed until every field holds such a key; choosing one shows the
message at each empty or wrong field. Choosing one right after typing a key, while the export is
still being prepared, says so at the bottom left: choose it again a moment later. ScopeΣ cannot check that the epic exists. Rovo first
checks every key and skips and reports each task whose epic it cannot find; it never creates
a task without its epic. ScopeΣ does not store the keys: they are gone when you close the dialog.

## 3. Read "What will be exported"

After the first tick the dialog shows the totals, for example
**5 epics · 11 tasks · 356 hours** in the screenshot above. The hours are the expected effort of all exported
tasks. Note these three numbers; you compare them with Jira later. With Story the line says
"stories"; for existing epics it reads **7 tasks · 53.75 hours · under 2 existing epics**; for
epics only just **4 epics**.

The dialog also shows notices. Red notices starting with **Export refused:** block the
export until you correct the project. The other notices only inform you.

| The dialog says | What it means | What to do |
|---|---|---|
| **Not exported: no Epic group above (3)** | The listed work packages are inside an exported group, but no group above them is ticked Epic, so they would have no epic in Jira. They are left out; everything else is exported | Tick Epic on a group above them, or accept that they stay out |
| **Not exported: no estimate (2)** | The listed work packages have no estimate, or an expected effort of zero. They are left out; everything else is exported | Nothing, or add an estimate and open the dialog again |
| **Export refused:** expected effort is not fully allocated to phases | A listed work package has expected hours that are not assigned to a phase ("6 of 10 h allocated"). Jira hours would no longer match the project | Allocate the remaining hours in the estimate of each listed work package |
| **Export refused:** Jira accepts titles of up to 255 characters, phase suffix included | A task title (with its added phase) or an epic name is too long for Jira | Shorten the listed titles |
| **Export refused:** these phases would get the same Jira phase label | Two phases have names that turn into the same label, such as "Test / QA" and "Test QA". Rovo could not tell their items apart | Rename one phase of each listed pair |
| "N work packages sit directly under the project, outside any group." | They cannot be exported in this version | Move them into a group if they must go to Jira |

![The dialog refusing the export because one title is longer than 255 characters; the package buttons are greyed.](../promotion/2026-11/manual/img/pm-25-jira-refused.jpg)

While the package buttons are greyed, the line at the bottom left gives the reason:
"Tick at least one group.", "Preparing the export…" (wait a moment), "Correct the listed
work packages first.", "Enter a valid Jira epic key for every Epic group." (existing epics) or "Nothing to export." (no ticked group holds a work package with
expected effort above zero under an Epic group).

## 4. Take the package

When the export is ready, the bottom left shows the **run label**, for example
`wpexport-20261128T214053Z`. Every item of this export carries it in Jira. It is the date
and time (UTC, to the second) at which the package was prepared, so a package prepared
later carries a later label. The label names no project: two packages prepared in the
same second, for example by two people, share it.

| Button | What you get | Use it for |
|---|---|---|
| **Copy instructions** | The instruction text for Rovo, data included, on your clipboard | The normal route |
| **Download instructions (.md)** | The same text as a file | When copying fails, to keep what you sent, or to look up a row later |

The file name ends in the same time as the run label
(`ScopeSigma-jira-<project code>-20261128T214053Z.md`), so a downloaded file tells you later
which run it was. You do not have to download anything.

## 5. Paste into Rovo

1. Open Rovo in Jira and start a **new chat**.
2. Switch Rovo to **Thinking** mode before pasting these instructions. Auto mode is unreliable for this import.
3. Paste the instructions and send them. In the run shown below the downloaded .md file was attached instead, and that worked. Add nothing of your own, and do not ask for a
   report; the instructions already demand one.
4. Rovo asks **which Jira space** to use. Choose or name one space. Everything is created there.
5. If Rovo finds likely **duplicates**, it stops, shows the list and asks you about each
   one: **skip** this row, or **create it anyway**. A duplicate is an existing item with
   the same ID label and the same phase label, usually from an earlier export of the same
   group. Answer "skip" unless you really want a second item.
6. Rovo may ask for your **approval** before it creates items; in the run shown below it
   asked twice. Compare its numbers with the dialog, then choose **Confirm**.
7. Let Rovo finish. It creates the epics first, then the tasks.

Rovo is told to copy titles and descriptions exactly, to create no subtasks, to set no
assignee, due date, sprint or priority, and to skip a row rather than repair it.

### A real run: what Rovo asks

Screens from a run on 28 November 2026: the demo project DEMO-CHARTS, 23 rows (4 epics,
19 tasks, 1,084 hours), into the Jira space DEMO. Rovo words its questions anew each time,
so yours will differ in detail. The space name and item keys in the screens are invented.

![Rovo asks which Jira space to import the 23 rows into; DEMO (Recommended) is chosen.](../manuals/src/assets/jira-rovo-space.png)

**Space.** Rovo offers the space you have open. Choose it, or name another one. The rows,
epics and tasks in the question should already equal the dialog's numbers.

![Rovo lists 4 epics by name and 19 tasks with 1,084 hours and asks to Confirm or Cancel.](../manuals/src/assets/jira-rovo-approve.png)

**Approval.** Rovo lists what it will create: the epic names, the number of tasks and the
hours. Compare them with the dialog, then choose **Confirm**. In this run nothing existed
yet at this point.

![Rovo asks to confirm creating the 19 tasks under the epics DEMO-111 to DEMO-114.](../manuals/src/assets/jira-rovo-approve-tasks.png)

**Second approval.** In this run Rovo created the four epics, then asked again before the
tasks, with the epic keys and the tasks per epic. Choose **Confirm** again. Cancelling here
would leave the four epics in Jira without tasks.

**"One thing to check".** Rovo may point out a work package whose group and phase have
different names, here "Signal mapping" in the group Design and the phase Build. That is
correct: the epic "Build - Design" holds the Build work of the group Design. Confirm.

## 6. Read Rovo's import report

Rovo's last message should be the import report. The instructions require three parts, in
this order. If the report is missing or incomplete, see "When something goes wrong".

1. **Not imported (NOK):** each row Rovo did not create, with the reason, for example
   "skipped as duplicate of ABC-12 on my instruction" or "work type does not exist in
   this space". "None" when every row was created.
2. **Imported (OK):** each created row with its Jira key, work type, title, parent epic
   and original estimate.
3. **Totals:** rows in the file, imported and not imported; epics and tasks created; the
   sum of the original estimates beside the hours the file holds. For existing epics the line
   names the number of tasks and existing epics in the file; for epics only, the number of
   epics and no hours.

The export is complete when "Not imported" says "None" and the totals equal the dialog's
numbers. For the screenshot in step 2: 16 rows, 5 epics, 11 tasks, 356 hours.

### A real run: the import report

The last message of the same run:

![Rovo's import report for wpexport-20261128T174611Z into DEMO: all 23 rows imported, Not imported: None, and the first rows of the Imported table.](../manuals/src/assets/jira-rovo-report.png)

![Totals: 23 rows, 23 imported, 0 not imported; 4 epics, 19 tasks; 1084 hours beside the 1084 hours the file holds.](../manuals/src/assets/jira-rovo-report-totals.png)

- **Opening.** Rovo says how many rows it imported, that it found no likely duplicates,
  and that it compared the new items with the file.
- **Not imported:** "None". Every row was created.
- **Imported:** one line per row with its Jira key. Epics come first and show a dash for
  parent epic and original estimate, because epics carry neither.
- **Totals:** 23 of 23 rows, 4 epics, 19 tasks, and 1084 hours beside the 1084 hours the
  file holds. Nothing is missing against the file; compare the three numbers with the
  dialog as well.

The matching search in Jira is `project = DEMO AND labels = wpexport-20261128T174611Z`; it
should list 23 items.

## 7. Check the result in Jira

Rovo is an AI assistant, so check its report against Jira once.

1. **Count.** Search the space you used for the run label:
   `project = ABC AND labels = wpexport-20261128T214053Z` (ABC is the key of your space). The
   number of items equals epics plus tasks from the dialog. Add `AND type = Epic` or
   `AND type = Task` to count each kind.
2. **Hours.** Rovo's report gives the sum of the original estimates; it should equal the
   dialog's hours. To check it yourself, show the column **Original estimate** in the
   result list, or export the list to a spreadsheet and add it up. Jira shows hours and
   minutes: 12.25 hours appear as 12h 15m, and a value such as 3.333334 hours as 3h 20m.
3. **One work package.** Open any task and click its `wpid-…` label. Jira lists every
   task of that work package, one per phase. To find a work package from the ScopeΣ side,
   look up its title in the data block at the end of the instructions; the `wpid-…` label
   stands in the same row.
4. **Spot check.** Open one split task. Its description shows the group path, the phase
   and "Part: 1 of 2 (whole work package: 24 h)" on separate lines.

One work package can be several Jira tasks. To count work packages in Jira, count
distinct `wpid-…` labels, not tasks. To check tasks, epics and hours, use the run label.

## Without Rovo: Jira's importer

In the dialog, set **Hand over with** to **Jira importer (CSV files)**. Instead of the
instructions you get CSV files for Jira's own importer, made from the same selection, labels,
estimates and run label. The app does not connect to Jira or save a record of this export.
The keys you type stay in the dialog.

1. Choose **Download epics file (.csv)** and import it using Jira's CSV importer
   (UTF-8, comma-separated), mapping the columns as shown below.
2. In Jira, look up the key of each new epic (for example `PLAY-134`) and type it in the
   dialog next to the epic of the same name. The key fields appear once the epics file is
   downloaded. The **Download tasks file (.csv)** button stays greyed until every epic has a
   key that looks like one; the line above the fields says why, and choosing the button shows
   which epic lacks one. Each epic needs its own key: the same key typed for two epics is
   refused. When two epics have the same name, their fields show the epic's row in the epics
   file and the epic's `grpid-` label; in Jira, copy the key of the epic labelled with that value.
   Downloading a new epics file clears earlier epic keys. Enter the new epic keys
   after importing the file in Jira.
3. Choose **Download tasks file (.csv)** and import it the same way. Each task's Parent is
   set to the epic key you typed. With **Story** as work type the file holds stories, and the
   dialog's steps say "story" instead of "task".
4. **After importing, check one task's estimate.** Open one task in Jira and check its
   original estimate against the hours listed under **Hours to check in Jira**. The dialog
   lists the first three tasks and the total for all tasks. Expand **All … tasks and their
   hours** to see the rest. Jira shows 8 hours as 1 day, so 9.5 hours appear as
   “1 day, 1 hour, 30 minutes”.

| Column in the file | Jira field | In |
|---|---|---|
| Summary | Summary | both files |
| Work type | Issue Type | both files |
| Parent | Parent | tasks file |
| Description | Description | both files |
| Original Estimate | Original Estimate | tasks file |
| Labels | Labels | both files |

Leave **Map field value** unticked.

The mode decides the files: **work packages under existing epics** gives only the tasks file
(the Parent is the key you typed per group), **epics only** gives only the epics file. Keep
the dialog open between the two steps. The tasks file is made from exactly what the epics
file was made from, with the same run label, even if someone changes the project meanwhile.
Changing the ticks, the mode or the work type after downloading the epics file asks for the
epics file again. If you close the dialog in between, open it again, tick the same groups,
choose **Download epics file (.csv)** again but do not load that file, then type the keys
and download the tasks file; it carries a new run label.

Limits of this route:

- **No duplicate check.** Loading a file twice creates every item twice. Rovo's route asks
  about duplicates; the importer does not.
- **Original Estimate is written in Jira's importer unit.** In the Jira Cloud tested so far,
  the importer reads the column in a unit 60 times smaller than seconds, so the file holds
  hours × 216,000 (1.5 hours → `324000`). If your task shows other hours than the dialog lists
  for it, stop and report it before loading more files. A phase share so small that it rounds
  to 0 in this unit (at most 0.000002 hours) is left empty, so Jira sets no estimate rather than 0.
- A title or description that starts with `=`, `+`, `-` or `@` gets a leading `'` for
  spreadsheet safety, and the importer keeps it. Remove that one `'` in Jira by hand.

To check the result, use the run-label search of step 7 (count and hours).

## What an export leaves out

An export only hands over what the dialog lists under "What will be exported". It leaves out,
and always says so in the dialog:

- groups you did not tick **Export**: an export of only the software groups holds only software;
- work packages with **no Epic group above** them, listed with their count;
- work packages with **no estimate** or zero expected effort, listed with their count;
- work packages directly under the project, outside any group (a note gives their number);
- retired items, contingency and commercial buffer, which are never exported.

**A changed estimate.** The export never updates Jira. When an estimate changes after the
export, correct the original estimate of that task in Jira by hand. Hours already logged on the
task in Jira stay as they are; ScopeΣ never touches them.

**The target Jira space** is chosen inside Jira, not in ScopeΣ. Rovo asks for it before it
creates anything; with the importer you choose it in Jira's import screens. To try an export
safely, for example for a first test:

1. In Jira, create or pick a test space (for example a "Playground" space) where you may create
   epics and tasks.
2. In ScopeΣ, tick Export (and, if needed, Epic) on one small group and copy the instructions.
3. Paste them into Rovo in Thinking mode and name the test space when Rovo asks.
4. Compare Rovo's report and the run-label search with the dialog's totals.
5. Delete the test items in Jira when you are done (see the end of "When something goes wrong").

## When something goes wrong

| What you see | Likely cause | What to do |
|---|---|---|
| Rovo skipped rows ("Not imported") | The reason is in the report: the work type does not exist in the space, the parent epic was skipped, or Jira did not accept the text | Remove the cause (for example, have Epic and Task added to the space). **A whole epic with its tasks is missing:** export the same groups again and paste again. Rovo reports the items that already exist as duplicates: answer "skip"; the missing epic and its tasks are created. **A task is missing but its epic exists:** create the task in Jira by hand under that epic and copy title, description and labels from its row in the data block at the end of the instructions. Take the estimate from the column **Estimate Hours** and type it with the unit (`7.5h`); the column Original Estimate holds seconds. Where a title or description starts with a single `'` directly before `=`, `+`, `-`, `@` or a space, leave out that one `'`; keep every other apostrophe. A second run does not create it, because Rovo skips the tasks of an epic it skipped |
| Existing epics: Rovo skipped every task of a group because their epic "cannot be found" | The typed key is wrong, belongs to another space, or is not an epic | Look up the epic's key in the space you chose, open the dialog again, tick the same groups, type the right key and paste the new instructions. Rovo reports tasks created in the first run as duplicates: answer "skip" |
| Items have the wrong type, or are subtasks | Rovo ignored the instructions, most often in Auto mode | Change the type in Jira by hand, or delete those items in Jira and run the export again in Thinking mode |
| Rovo reports duplicates | The same work package and phase were exported before | Answer "skip" per item to keep the existing one. "Create anyway" makes a second item. Existing items are never updated; correct a changed estimate in Jira by hand |
| A title or description starts with `'` before `=`, `+`, `-`, `@` or a space (`'+Label printer`) | The data block puts a `'` in front of a title or description starting with `=`, `+`, `-` or `@`; Rovo is told to leave it out and did not | Remove that one `'` in Jira by hand. Keep an apostrophe that belongs to the title |
| No import report, or an incomplete one | Rovo stopped early or was not in Thinking mode | Ask Rovo: "Give me the import report described in the instructions." Then check with the run-label search in any case |
| Counts or hours differ from the dialog | Rows were skipped, the import stopped halfway, or you compare with a later run label | Compare with Rovo's "Not imported" table and add each missing row as described in the first line of this table. Items created by a second run carry its run label; search for both labels to see everything |
| "The instructions could not be copied." | The browser blocked the clipboard | Choose **Copy instructions** again, or **Download instructions (.md)**, open the file and copy all of it |
| "The Jira export could not be prepared." | The server could not be reached | Check the connection and try again. If someone changed the groups meanwhile, close the dialog, open it again and tick the groups again |

To remove a test import, search the space you used for the run label
(`project = ABC AND labels = wpexport-…`), compare the Jira keys with the "Imported" table
of Rovo's report, then delete exactly those items in Jira. ScopeΣ cannot do that for you.

## Read logged effort back from Jira

1. In Jira's issue search, export the whole project or a filter that includes **every issue
   of the work packages concerned across every phase epic**. Exporting one epic, sprint
   or date range can give an incomplete total. Choose a CSV with **Issue key**, **Time Spent**
   and **Labels**. Include **Summary** to identify problem rows more easily.
2. In Scope or Estimates, switch to **Editing**. Open **Import ▾ → Read logged effort from Jira…**,
   choose a Change Set if asked, select the CSV and choose **Preview Jira file**.
3. Review the recorded hours, the file hours and the issue count for each work package. Hours come
   from the issues' own **Time Spent** values. **Σ Time Spent** is ignored so sub-task time is
   counted once. The preview skips exported epics with one `grpid-…` label and no `wpid-…` label.
   When exported epic rows carry their own logged time, the preview says how many, for example
   "The file includes time logged directly on 2 epics. That time is skipped."
   A work package keeps its value when it has no time logged in the file or
   a problem row that names it. Review the problem list and correct any export issues in Jira.
4. **Lower than recorded** rows start unticked. Select one only after checking the export
   contains every issue with that work package's label. Choose **Save actual effort** to replace
   the recorded hours for the ticked work packages. If the project changed, preview again.

## Not yet

Updating Jira after an estimate changes and storing epic keys in the project are outside
the current Jira file workflow.
