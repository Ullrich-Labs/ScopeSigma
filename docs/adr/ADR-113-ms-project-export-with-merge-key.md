# ADR-113 — MS Project export with a merge key

**Status** Accepted by the owner on 2026-12-05 (#937, part of #923, D-215)

Project managers schedule in MS Project desktop. They export from ScopeSigma
repeatedly. Each export must update progress and add new items without
overwriting, deleting or disturbing tasks that were added or changed only in MS
Project. The owner chose option A on 2026-12-03 (Excel file plus a saved MS Project
import map) and answered the open questions on 2026-12-05.

## Decision

1. **File.** A read-only export writes one `.xlsx` workbook with one sheet,
   `Tasks`. It has a header row and one row per group (MS Project summary task) and
   work package (task), in tree order. Columns: Outline Level, Name, ScopeSigma code,
   Department/Expertise, Contract type, Phase, Work (hours), Start, Finish, Actual
   Work (hours), % Complete, ScopeSigma ID, Status. The workbook reuses the Staffing
   export's dependency-free xlsx writer. The export adds no dependency, migration or
   stored record.
2. **Merge key.** The ScopeSigma ID column holds the stable scope-item UUID. The user
   guide documents two saved MS Project import maps. Both map the ID to the custom
   text field Text30:
   - **"ScopeSigma first import"** creates the MS Project file. It maps every column,
     including Outline Level, Start and Finish.
   - **"ScopeSigma merge"** uses Text30 as the merge key with "Merge the data into
     the active project". Matched tasks update only the mapped fields: name, work,
     actual work, % complete and the text fields. Unmatched rows are added as new
     tasks at the bottom. MS Project never touches tasks without a ScopeSigma ID.
3. **Dates for new tasks only.** A work package gets Start and Finish only when the
   phases of its expected effort have dates: the earliest start and the latest finish
   of those phases. Groups carry no dates; MS Project rolls them up. The merge map
   sends Start and Finish to the custom fields Date1 and Date2, never to Start and
   Finish. Later exports therefore never overwrite MS Project scheduling, links,
   constraints or resources. New tasks show the ScopeSigma dates for the project
   manager to apply.
4. **Phases as text.** Phase is a text column listing the phases of the work
   package's expected effort in plan order. It adds no summary level.
5. **Retired items.** Items retired in ScopeSigma stay in the file with status
   "Removed in ScopeSigma" and their last recorded values. They are never omitted,
   so a merge never loses a task the project manager scheduled.
6. **Selection.** The dialog works like the Jira export. It exports the whole
   project by default, or the ticked groups. The ancestor groups of ticked groups
   are included as summary rows, so outline levels stay the same in every export.
   Work packages outside any group are exported only with the whole project.
7. **No VBA.** A macro that places new tasks under their group (option B) is not
   part of this decision. It may become a later option.

## Consequences

- Export logic lives in a pure domain module. The route handler validates the
  request and reads one read-only, project-isolated snapshot. It writes no revision,
  change set, audit event or export record.
- MS Project owns scheduling after the first import. New items arrive at the bottom
  of the plan, and the project manager moves them into place once.
- The owner's MS Project desktop trial accepts the export. It runs three successive
  exports with MS-Project-only tasks added in between. Fixes found by the trial
  follow under #937.
- Out of scope: importing from MS Project, Project for the web, resources and
  dependencies.
