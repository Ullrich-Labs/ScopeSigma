# ScopeΣ bounded internal pilot

D-096 (2026-10-31) freezes presentation/polish and deferred the operator-guide rebuild
until after pilot start; D-112 (2026-10-31) moves that rebuild to before pilot start. D-100 amends the freeze for persistent Edit mode and
supersedes D-090 multi-edit. Pilot project, participants and dates remain owner decisions.

**DRAFT — NOT STARTED. Prepared 2026-10-03.** This is a proposed two-week pilot
with two or three internal participants, using one agreed local host. No participant,
start date, project, budget or launch approval has been assigned. Preparing this
plan does not approve the release or establish pilot results.

**Pilot preparation pack (2026-10-31, DRAFT):** [docs/operations/pilot/](pilot/README.md) holds the
fill-in documents for launch: boundary proposal, paired task cards with two cases each
and answer keys, measurement sheet, authorization page for signature, participant quick
start and a launch checklist that turns each gate below into an owner action. It decides
nothing and passes no gate.

The purpose is to learn whether people can find scope, review an estimate and
explain a change more clearly and quickly than with their current method. Record
confusion, incomplete tasks and support effort as well as successful timings.
The accepted M4A/M4B/M5 guides and delegated M6 verification remain accepted;
participants do not need to repeat those scripted acceptance tests.

## Decisions and launch gates

| Decision / gate | Required record before launch | Current state |
|---|---|---|
| Accountable people | Requesting project owner has accepted backup/recovery responsibility; other roles, participants and alternate cover still to be agreed | Backup owner approved; other assignments pending |
| Pilot boundary | One approved project/dataset, eligible tasks, allowed changes, host, two-week start/end dates and review date | Pending |
| Investment | Staff-time allowance, remaining investment cap and measurable workflow targets under [delivery controls](../15_DELIVERY_AND_PILOT_CONTROLS.md) | Pending |
| Backups | Policy A and owner approved; browser capture/download and separate-instance restore verified under ADR-033. D-081: a verified off-device copy (matching checksums, passing restore drill from that copy) is required before pilot approval | Local workflow verified and active; off-device copy required by D-081, not yet done |
| Platform | D-079 / [ADR-039](../adr/ADR-039-dell-linux-release-and-production-runtime.md) (2026-10-17): the Dell Linux host running the built runtime (D-080), served by Caddy at `<site-host>` to the trusted LAN. Supersedes the Windows-only scope of ADR-031; Windows and macOS are NOT VERIFIED for current revisions | Scope approved; no pilot launch implied |
| Candidate | Owner reviews the updated candidate including ADR-033, the Git handoff and the release matrix; tests retain their original pre-commit identity | Fresh evidence and delivery available; owner release review pending |
| Pilot authorization | Explicit owner permission to start this bounded pilot, including accepted limitations and any allowed writes | Pending |

Pilot authorization and final V0 release approval are separate decisions. Do not
mark either accepted from a completed checklist. Original non-censored workbook
validation remains `PENDING_REFERENCE` under ADR-024. The completed
`«LIVE-PROJECT»` import and B01–B08 rehearsal changes must not be repeated.

Participants use `https://<site-host>/` from the trusted LAN (D-079); no
other network or internet exposure is allowed without a new decision. Each participant
sets **Your name** in the avatar menu at the upper right before editing (D-082). These
`LOCAL_UNVERIFIED` names are attribution, not authentication; keep the private session
log of who attended. Preserve all existing projects, history, workbook
inputs and backups. Any new pilot project or import requires a separately reviewed
setup scope; this plan is not an instruction to clone or import data.

## Proposed size and cadence

| When | Activity | Proposed time per participant |
|---|---|---:|
| Before day 1 | Owner resolves launch gates; technical owner records the host, candidate, backup evidence and approved dataset | Setup recorded separately |
| Days 1–2 | Short orientation and one untimed familiarization case | 15 minutes |
| Days 2–5 | First round: three comparable tasks below, once in each method | 40–60 minutes |
| Days 6–9 | Second round: equivalent fresh cases, reverse method order | 40–60 minutes |
| Day 10 | Review findings, operating effort and continue/change/stop recommendation | 20 minutes |

These are planning allowances, not measured results or an agreed budget. A participant
may stop a task after ten minutes and record it as incomplete. Do not extend the
pilot automatically. One genuine item update may be observed during ordinary
authorized use; it is optional and separate from the three paired review tasks.

## Prepare comparable tasks and measurements

The domain reviewer selects two comparable cases for each task, with answer keys
prepared privately before timing. Use the same scope, metric, date/state and required
answer for both methods. The existing workbook stays read-only. If the current
method lacks an equivalent historical pair, mark the comparison unavailable and
report ScopeΣ time alone; do not manufacture a before/after savings claim.

Alternate method order across participants and reverse it for round two to reduce
learning effects. Use fresh equivalent questions rather than memorized answers.
Record order, prior experience, interruptions, assistance and any difference in
case complexity. This small sample supports a pilot decision, not a statistical
or organization-wide productivity claim.

Copy [pilot_measurements.csv](../templates/pilot_measurements.csv) and
[pilot_investment_and_value.csv](../templates/pilot_investment_and_value.csv) into
the approved private pilot folder after authorization. Use the existing CSV columns.
Add `SCOPE_LOOKUP` rows for task 1; use `ESTIMATE_REVIEW` for task 2 and
`BRANCH_CHANGE` for task 3. Give each observed row a unique measurement ID and
participant alias. Leave unperformed import, conflict and restore workflows blank
or label them not performed in notes; do not repeat them to populate a template.
The pack's [measurement sheet](pilot/measurement-sheet.md) records each attempt
(time, completion, confusion, assistance) and rolls up into these templates.

- Start timing when the question and ready starting screen are provided; stop when
  the participant submits an answer for review. Record active normal task time in
  `excel_minutes` and `scopesigma_minutes`; name the actual comparator in notes if
  it is not Excel.
- Record exception-handling and rework minutes separately, naming the affected
  method. Use a separate row when both methods incur these costs so totals remain
  attributable. Do not also include these minutes in normal task time. Record
  wall-clock time and interruption duration in session notes.
- Grade completion and answer correctness against the private answer key. Keep
  failed/incomplete samples and assistance counts; report them beside timings.
  Never treat an incorrect fast answer as a saving.
- Record setup, training, recovery, support, maintenance and tools in the investment
  template, separately from task timings. Without agreed currency/rates, report
  minutes and hours only. Recovered capacity is not automatically a cash saving.

At review, report sample counts, completion/correctness, paired time differences,
median and range by task and method, and total support/exception/rework effort.
Do not extrapolate annual benefit without observed frequency and approved valuation.

## Participant starting state

Allow about **3 minutes**, outside task timing. The operator first checks service
health and backup readiness using the [pilot runbook](PILOT_RUNBOOK.md); do not
start or replace a running service just to begin a session.

1. Open the agreed address, `https://<site-host>/` on the trusted LAN
   (D-079/D-080). Record the revision from **About ScopeΣ** in the **Help (?)** menu (also shown as
   "rev …" at the end of the status bar).
2. Select the agreed project in the **project switcher** beside the wordmark. Confirm its name
   against the private task card. The upper-right mode control must read **Viewing**.
3. Click the **Scope** tab, in the navigation row beneath the header. Clear the box
   with placeholder **Search code, title or hierarchy…** (accessible name
   **Search scope**), click **Clear all** after the filter chips in the grid toolbar
   if shown, then **Expand all** to the right of the search box.
4. Record **Snapshot #n** from the status bar, project alias, candidate and window size.
   Use the participant's normal desktop or compact-laptop window and keep it the
   same for paired observations. Ask them to note difficult scrolling or labels.

**Expected:** The agreed project is visible in View mode with no unintended filters.
Missing or different starting data is a setup issue: stop timing and record it.
The task cards below are navigation aids; assistance remains a recorded observation.

## Task 1 — Find scope and answer a daily question

**Starting state:** the Scope tab as above; private card names one work package and
asks for its expected effort, quoted effort and estimate coverage/any warning.
**Allowance:** 5–8 minutes per method.

1. Enter the approved code or title in **Search scope**, above the grid. Use
   **Expand all**, to its right, if the matching item is inside a collapsed group.
2. Click the work-package title. In the details panel on the right, open
   **Overview**, then **Calculation** if needed to explain the estimate.
3. State the requested values and whether the result is incomplete or qualified.
   Explain which values belong to the leaf and which are a group rollup. Close
   the pane using the **×** at its upper right (**Close details**), or leave it open.

**Expected:** The answer matches the agreed case and does not add group rollups
to their children or mix quoted effort with expected effort. A missing estimate
is identified as missing, not interpreted as zero. While **Search scope** is active,
group rows add up matching items only; a whole-group value comes from the group's
**Whole-group effort** in its details panel. Capture unclear terms and the
number of prompts/help requests.

## Task 2 — Review an estimate and explain its inputs

**Starting state:** Approved project, View mode; card names one stored estimate,
its calculator profile and the specific review question. **Allowance:** 5–8
minutes per method.

1. Click the **Estimates** tab in the navigation row below the header. Clear
   **Search scope** and use **Clear all** (after the filter chips) if shown.
2. In the toolbar above the calculation grid, choose the card's **Calculator
   profile**. Select **Inputs**, **Components** or **Results** beside it to answer
   the question; use **Search scope** to locate the named package.
3. Click the package's **Expected (h)** result cell in **Results** to open its
   **Calculation** details. Explain the stored inputs/component result and any
   shown override or warning. Submit the answer, then close the panel with its
   upper-right **×**.

**Expected:** The participant can distinguish inputs, calculated outputs, model
provenance and an explicit override. The answer matches the stored case. A profile
filter covers its matching packages, not necessarily the whole project. No input
or formula is changed during this task.

## Task 3 — Explain a branch change between saved baselines

**Starting state:** Approved project with an existing coherent A/B pair and a
matching comparison task for the current method. The card identifies the baseline
names, snapshot numbers, metric and branch. **Allowance:** 8–10 minutes per method.

1. Click the **Baselines** tab in the top navigation row. In the toolbar of the comparison
   card, choose the card's **Baseline A**, **Baseline B** and **Metric** in that order.
2. Read A, B and **B − A** in the summary bar above the card. Check that it says
   **Exact reconciliation passed**. On **Summary**, set **Group comparison** to
   **Hierarchy branch** and read the requested branch's A, B and Delta: this is the
   branch's net change. Then choose **Work packages**, whose Delta column is each
   package's project-level change.
3. Use **Search comparison** below the tabs and **Comparison branch** to find the
   requested branch. Click an underlined work-package title to open its signed
   contributions in the details pane; check **Exact match**. Close with the pane's upper-right
   **×** (**Close contributions**) or **Close**. Use **Components** if the explanation needs it.
4. State the net branch change and its material contributors. Keep moves/renames
   distinct from numerical changes and overlapping tags distinct from additive
   scope. Finish the timed answer before optional report handling.
5. If the task card requests evidence, open **Export ▾** in the toolbar and choose
   **Download comparison report (.md)**. Store it privately.
   Record this time separately unless report production is required in both methods.

**Expected:** The explanation reconciles to the selected metric and saved states.
The report identifies A/B and **Reconciliation: PASS**; it is a report, not a backup.
Changing the metric resets the comparison to **Summary** and clears its filters.
No new baseline or rehearsal change is required for this task.

## Optional observation — One real authorized item update

Only perform this if the pilot authorization identifies a dedicated pilot project,
an actual approved title correction and the responsible reviewer. Never use
`«LIVE-PROJECT»`, an existing demonstration project or an original workbook as an
editing exercise. **Starting state:** the Scope tab, agreed project/item and exact
old/new title on the task card. **Allowance:** 5–10 minutes; record it separately.

1. Click **Viewing** at the upper right to switch to **Editing**. In the amber editing
   bar below the tabs, click **Choose reason** (or **Change**) to open the Change Set chooser
   in the Details pane. Select the approved Change Set and choose **Use Change Set**.
   If a new one was authorized, click **New Change Set** in the chooser, enter its agreed **Change Set code**,
   **Change reason** and **Internal reason**, then **Create Change Set**.
2. Click the agreed item's title in the grid, then **Edit item** in its details
   panel. Change only **Title** to the exact approved text and click **Save item**
   in the pane footer. On a laptop, scroll inside the pane to reach lower fields.
3. Edit stays active after the save (D-100); click **Editing** in the mode control to return to **Viewing**.
   Reopen the item and choose **History** in the details panel to inspect the new revision and recorded reason. Check the
   agreed estimate and other visible associations remain as before.

**Expected:** A new immutable revision records the correction; prior history and
baselines remain readable. If there is a conflict or unexpected result, stop and
record it. Do not force a save or correct the database directly. No title change
is authorized merely by inclusion in this draft.

## Private findings log and failure reporting

Keep detailed logs, task cards, source-bearing exports, screenshots, dumps and
receipts outside Git in the approved private folder. The repository's existing
`reports/private/` is ignored; an approved off-device backup remains separately
required. Use aliases in any repository summary and review it before publication.
Do not write results into this plan or populate blank templates with assumed values.

Use this companion note for each measurement row or issue:

```text
Session / measurement ID:
Date, participant alias, role and prior familiarity:
Host/platform, window size, candidate, project alias, snapshot or A/B pair:
Task and method order; private answer-key reference:
Start/end; normal task minutes; exception/rework minutes; interruptions:
Outcome: correct / incorrect / incomplete; assistance count and type:
Usability rating: 1 very difficult ... 5 very easy; reason in participant's words:
Issue: action/step -> observed result -> expected result:
Visible error, selected metric/tab/filters, reproducibility:
Private evidence reference; no credentials or connection strings:
Severity: stop / blocks task / friction; owner and follow-up status:
Practical value: what decision became easier, or what still requires the old method:
```

A sanitized review contains participant/sample counts, completion rates, time
summaries with exceptions, anonymized usability problems, setup/support costs,
evidence references and unresolved limitations. Never publish source project names,
rows, private paths, people, screenshots or original workbook details by default.

## Stop criteria and exit decision

Stop writes immediately and notify the technical owner for an unexpected project,
unexplained stored-value change, history/baseline inconsistency, failed reconciliation,
suspected stale overwrite, or backup coverage outside the agreed data-loss limit.
Preserve the draft, error and evidence. Do not delete records, restore over the
working database, weaken validation or repeat a save without reviewing its outcome.
Pause all pilot use for unauthorized exposure or uncertain data access.

Stop an individual task when its allowance expires, its inputs are not comparable,
or it requires a future feature. Record the failure/missing capability and move
to another eligible task. Phase-distribution rules and simpler PM/management views
remain future proposals; participant feedback does not authorize implementation.

At the agreed review date the owner records **continue**, **change the bounded
pilot**, or **stop**, supported by correctness, usability, observed timings and
actual operating cost. Compare the results with the targets and cap agreed before
launch. If the evidence is insufficient, record that and seek an explicit extension
with a new limit. Preserve pilot data under the approved policy; stopping is not
permission to delete it. Any final V0 release approval is separately recorded in
the release package and is never inferred from a favorable pilot review.

UI labels and locations were checked against the current workspace, details pane,
editing and baseline components and existing M4B/M5/M6 guides on 2026-10-03. This
was document preparation and source inspection, not a new browser execution or
participant trial. Historical verification manifests remain unchanged.

Before running examples, replace angle-bracket placeholders with the installation values
kept in the private site record (available to the operator).

Site-specific values for the production installation are kept in the private site record (SITE_PRIVATE.md in the private repository)
