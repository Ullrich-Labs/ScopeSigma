# Pilot preparation pack

**DRAFT FOR OWNER DECISION. Prepared 2026-10-31 (task W2-6). No gate is passed, no
pilot is authorized and nothing here decides for the owner.** The pack turns the
[internal pilot plan](../INTERNAL_PILOT_PLAN.md) into documents you fill in and sign.
Every owner choice is marked `«OWNER: …»`. Every value that can only be read on the live
instance at setup is marked **compute at setup**, followed by the steps.

| # | Document | Who uses it | Purpose |
|---|---|---|---|
| 1 | [Pilot boundary proposal](boundary-proposal.md) | Owner | Choose the project, tasks, allowed changes, host, dates and review date |
| 2 | [Comparison task cards](comparison-tasks.md) | Facilitator, participants | Three paired tasks with two comparable cases each |
| 2a | [Answer keys](answer-keys.md) | Facilitator only | Keys for the synthetic cases and the setup steps for real-project cases |
| 3 | [Measurement sheet](measurement-sheet.md), [observations.csv](observations.csv), [support-log.csv](support-log.csv) | Facilitator | Time, completion, confusion and support effort |
| 4 | Pilot authorization | Owner (signs) | Accepted limitations, backups, allowed writes, stop criteria |
| 5 | [Participant quick start](participant-quick-start.md) | Participants | One page: Your name, Viewing/Editing mode control, find, explain a delta, what not to do |
| 6 | [Launch checklist](launch-checklist.md) | Owner, operator | Each open launch gate as a concrete action, including D-081 and project clean-up |
| 7 | [V0 manual validation](v0-manual-validation.md), [results CSV](v0-manual-validation-results.csv) | Tester, owner | 20 scripts in four sessions; synthetic UI exercises feeding the acceptance pack, with separate owner/agent evidence; approves nothing |

## Order of use

1. Read the boundary proposal and pick a project option (A, B or C). This choice decides
   which case set the paired comparison uses.
2. Work through the launch checklist. It points back to the other documents.
3. Sign the authorization page only after the checklist's required items are done.
4. Print the quick start and the task cards for participants. Keep the answer keys and
   filled sheets in the private pilot folder, not in Git.

## Status of facts used here

- UI labels and behaviour were checked against the source at `4331d5e` (live `e6a79b7`
  feature set) on 2026-10-31. This was source inspection, not a browser run.
- Re-checked against the source at `b1557c1` (source = `766c68d`; live `d83b438` changes no quoted label) on 2026-11-01
  after the overnight label changes (W3-9, W3-11, T2, W3-8, W2-M); stale labels were
  corrected (record). Source
  inspection only: launch checklist item L-9 still needs the browser walkthrough.
- Synthetic answer keys come from the committed seed definitions
  (`src/application/synthetic-*.ts`, `src/domain/fixtures/synthetic-project.ts`)
  evaluated with the maintained calculators, and from the committed M5 user guide and
  reports. Stored values on live are authoritative. Answer-key item K-0 confirms them
  before use.
- Real-project values are not in Git. They are either confidential (`«LIVE-PROJECT»`
  source rows) or do not exist yet (a newly imported project). Those cases are
  **compute at setup**.
