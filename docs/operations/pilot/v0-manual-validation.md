# V0 manual validation — tester pack

Use these checks to supply observations to the V0 acceptance evidence pack.
**This pack approves nothing:** a completed script is not pilot authorization, final V0 acceptance,
proof of every database rule, or evidence of usefulness on real work. Leave acceptance statuses to
the owner. The [participant quick start](participant-quick-start.md) explains the everyday reading
workflow; the [operator guide](../../user-guides/operator-testing/README.txt) teaches it in more depth.

## Streamlined acceptance (D-139, 2026-11-07) — supersedes the owner run below

Per D-139 / [ADR-077](../../adr/ADR-077-streamlined-v0-acceptance-and-multi-server-verification.md),
an agent now runs S1.1–S4.4 at both widths and the retests below as an automated browser run
with synthetic data, recording **Pass (automated)** per script with screenshots and observed
values. The owner does a guided walkthrough of about 45 minutes, a screenshot spot-check, one decision batch
and the H-6 decision. The scripts below remain the reusable human procedure and the automation's
specification. Earlier owner results stay historical.

**Recorded evidence update, 2026-11-07:** the official re-collection
at clean deployed `376cc7e` completed both widths: 19 Pass (automated) each, with S3.2
Pass (owner) carried forward from 2026-11-07 because report/export code is unchanged.
The earlier `82ebc76` collection
is historical; the new collection closes O-A1. The clean M7 gate
on deployed `376cc7e` passed all nine checks (exit 0; 3,262 / 110 / 342; production audit clean).
The deployment records live since
`2026-11-07T21:19:47Z`, exact clean source/images/19 migrations and R6/R11 release-image
verification. H-1 is met for that provenance; H-2 still needs actual V0 candidate selection.
The six stale row claims A-1/E-4/E-5/H-1/H-4/H-5 are refreshed in the
acceptance pack.
Owner walkthrough, remaining screenshot spot-check, final limitation reconciliation and
H-6 remain pending; the gate does not supply human judgment or pilot evidence.

## Owner walkthrough (~45 min, D-139) — reusable steps updated for D-143 / ADR-078

**Earlier run at `376cc7e`, completed 2026-11-08:** owner approved, all steps OK; suggestions OW-1–OW-9 in the
walkthrough record.

**Goal:** judge whether ScopeΣ is **clear and useful** (human sample for E-1–E-3).
The earlier automated collection and owner result above retain their recorded revision.
These reusable steps now describe the D-143 / ADR-078 app at integration `618b75e`
([design note](../../planning/V0_KEYBOARD_AND_MODE.md)); this update records no new owner pass.
For each step, note **Clear / Unclear / Bug** with one line why.

For the short **post-T5 owner retest (≤15 min)**: check click/M mode switching and the
**Mode options** menu; **New project… → Create project** keeps Editing and opens the
chooser; required fields have a red `*`; **Help (?) → Keyboard shortcuts** (also `?`)
shows the **Single-key shortcuts** switch. On a selected group use `w` to create a
work package, fill the required fields including **Department/Expertise** and **Contract type**,
then use Enter to create it. Press `e` to create an estimate and confirm the last-saved
calculator and first-input focus, allocation prefill, Shift+Enter preview and Enter save.
With that package selected use `e` again for Edit estimate. Global keys only work
outside text fields, open menus/dialogs/editors and when their action is available.
Record the verdict on the revision actually supplied after T5; H-6 remains the owner’s decision.

**Before you start (3 min)**

- From Windows, open PowerShell and keep this running: `ssh -N -L 18400:127.0.0.1:3400 <operator-user>@<site-host>`.
  Then open `http://127.0.0.1:18400` in Chrome or Edge (desktop window, 100% zoom).
- **Help (?) → About ScopeΣ → Technical details** must show the revision supplied by the maintainer after T5; stop if it differs.
- Data rule: create and change only the new project `VAL-<date>-WALK` (use a fresh code for a repeat). Do not edit or hide
  `VAL-20261105-WIDE` or `VAL-20261105-WIDE-INTAKE`. Do not start **Guided tour**. Never use port 3000 for this walkthrough.

**1. Orientation (5 min)**

1. Avatar (top right) → **Your name** → enter your name → **Save name**.
2. Look at the app bar (project switcher, split mode control **Viewing** and its **Mode options** chevron, Help), the workspace tabs (including **Scope**, **Estimates**, **Baselines** and **Plan**), and the status bar.
   *Without help, can you tell where you are, which mode you are in and which project is open?*

**2. Create the project (7 min)**

1. Click **Viewing** to switch to **Editing** (or press `M` outside text entry). Project switcher → **New project…** → Project code `VAL-<date>-WALK`,
   Project name `Walkthrough · synthetic` → **Create project**. Code and name are permanent. The project starts with a group titled `Walkthrough · synthetic`. Editing stays on and the Change Set chooser opens in Details.
2. In the open **Choose a Change Set** pane choose **New Change Set** → Change Set code `WALK-1`,
   fill the reason fields → **Create Change Set** (it is selected automatically). The notice reads “Project created. To start editing, choose a Change Set (BOOTSTRAP · Create project is ready), then open Project setup.” You may use that bootstrap Change Set instead of creating WALK-1.
3. Grid toolbar → **Phases** → **Add phase** → Phase name `Implementation` (no dates needed) → **Create phase**. Close the phase list.
   (**Project setup** — tags, dimensions, resource types — is optional; skip it unless you want to look.)
   *Is it clear what is required now and what can wait?*

**3. Add and estimate two items (10 min)**

1. **Add ▾ → Group at top level** → Title `1 Engineering` → **Create item**.
2. Select the group → **Add ▾ → Work package under selection** → Title `Control logic`, **Department/Expertise** `Software`, and **Contract type** `Effort based` → **Create item**. Repeat for `Commissioning`.
   Note the **Totals are incomplete.** message — is its meaning clear?
3. Select `Control logic` → **Create estimate** (Details footer). Calculator version **Direct Hours**;
   Direct expected effort · h `40`; Commercial mode **Entered effort + buffer**, Commercial buffer · % `10`.
   Under **Manual phase allocations**, the first row is already present: confirm Phase `Implementation` and Hours `40`, which follows the entered expected effort.
   **Validate calculation** (Shift+Enter in a single-line input) → **Save estimate** (Enter). Save requires a current preview.
4. Estimate `Commissioning` the same way with `24` h. **Direct Hours** is pre-selected from the most recently saved estimate and its first input receives focus. The first allocation row follows to `24` h. Manually editing its hours, adding another row or removing it stops following.
5. Open **Estimates** and look at the profile inputs/results; then return to **Scope**.
   *Can you tell expected effort, contingency, commercial buffer and quoted effort apart? Do the totals make sense?*

**4. Baseline A (4 min)**

1. **Baselines** tab. While you are in Editing, a banner says *“Editing is paused on this read-only tab. Switch back to Scope or Estimates to keep editing.”* — is that understandable?
2. **Create baseline** → Baseline name `A` → **Validate project** → **Confirm creation**.

**5. Edit (6 min)**

1. **Scope** (Edit resumes). Select `Control logic` → **Edit estimate** → effort `48`, allocation hours `48` → **Validate calculation** → **Save estimate**.
2. Same item → **Edit item** → rename to `Control logic reviewed` → **Save item**.
3. In the Details pane open the **History** tab.
   *Can you see what changed, by whom and in which Change Set?*

**6. Baseline B and compare (7 min)**

1. **Baselines → Create baseline** → name `B` → **Validate project** → **Confirm creation**.
2. Set **Baseline A** = A, **Baseline B** = B, **Metric** = Expected effort. Read the summary (A · B · B − A).
   Tick **Changed only**, then **View all contributions**.
   *Does the +/– explanation make sense? Could you explain it to a colleague?*

**7. Customer report (5 min)**

1. **Export ▾ → Open customer report (new tab)**. Read it as the customer would.
2. Optional: on the report page, **Download Excel (.xlsx)**.
   *Would you send this as it is? What is missing or confusing?*

**8. Wrap-up (3 min)**

- Click **Editing** to return to **Viewing**. Leave your new `VAL-<date>-WALK` project visible (an agent can hide it later).
- Overall verdict: clear enough for V0? Would you use it? Send the notes to the agent; Unclear/Bug items become
  findings, and the walkthrough is recorded as the human sample for E-1–E-3 before the H-6 decision.

**Other owner items:** L-8 and S3.2 are recorded. **L-7** is complete: the owner hid `«SECOND-LIVE-PROJECT»` and `«LIVE-PROJECT»` on 2026-11-08
(record). The instruction at the time, kept for the record, was to hide them
in the live app: simplest is to hide them yourself (Editing → project switcher → **Hide from project list…** →
**Hide project**). Alternatively allow an agent to do it with these narrow rules in the checkout's
`.claude/settings.local.json` (or via `/permissions`): `Bash(curl -s http://127.0.0.1:3000/api/projects)` and
`Bash(curl * http://127.0.0.1:3000/api/projects/*/visibility*)`.
Screenshot spot-check pointer: 376cc7e collection.

## Current owner validation scope — paused 2026-11-05; wording re-baselined 2026-11-06

The owner explicitly skipped the full compact-laptop repeat, reporting that they
have already verified scaling works satisfactorily. Continue the remaining scripts
once in the existing validation project. Record the omitted 1280×720 human repeat
as **Skipped — owner decision**, not a completed full workflow pass. The scaling
observation has no separately recorded viewport/browser/version. Automated desktop
and compact-width checks remain applicable; focused retests after relevant changes
remain appropriate. The two-width instructions below remain the reusable full-pack
procedure, overridden by this decision for the current owner run.
Owner record.

## Resume after the D-137 redesign — owner retests

Keep earlier observations as historical results; do not mark these retests passed without doing them.
Resume only after R4 is delivered, in this order:

1. **Import footer (D-135, still pending):** Click Viewing to switch to Editing → project switcher →
   Import project… → choose the synthetic intake file → Preview import. Change the proposed code/name,
   then use Validate changes in the fixed footer. Check Preview/Validate → Cancel → Import order,
   each action once, 9 px gaps, readiness text, Review warnings and each required acknowledgement.
   Scroll long preview content and keep the footer visible. Cancel → Discard changes; do not import
   another copy for this retest. Check the light-theme footer surface too.
2. **D-133 numeric entry:** Scope → Editing → amber bar Choose/Change → VAL-CHECK → Use Change Set →
   Control logic → Edit estimate. Recheck 10% buffer, a 12.5% preview, character filtering, dot decimals,
   and rejection of `1,5`. Cancel the draft. Choose **Phases** → **Edit Implementation**, set
   **Start date** to `2026-10-19`, and enter `20` in **Phase duration (days)**. Check that
   **End date** becomes `2026-11-13`. Choose **Cancel** → **Discard changes**. Rates remain decimal values in storage.
3. **D-134 layout/footer/precision:** use the same Edit estimate path at desktop, then 1280×720.
   The compact estimate editor fills the workspace with Back to grid. Check the 720 px content cap,
   fixed Validate calculation → Cancel → Save estimate footer, ordinary two-decimal entry,
   six-decimal allocations and exact saved higher-precision values; read-only hours show at least
   two decimals. Cancel leaves the saved 40 / 44 h unchanged at the original S1.3 checkpoint.
4. **D-135 Edit item:** Scope → Editing → VAL-CHECK → Control logic → Edit item. Check long content,
   fixed Cancel → Save item footer, keyboard submission and Cancel → Keep editing → Cancel → Discard
   changes. Item editor reflows in the pane/full-width view; return focus is visible.
5. Re-run S1.1–S1.3, then continue S1.4. The full compact-laptop human repeat remains skipped by owner
   decision; the focused compact estimate retest above remains applicable.

**Filter retest:** enter a search and apply a column checklist filter. **Clear all** removes column
filters and chips while keeping the search. Use the search clear button separately. Checklist values
are OR within a column, AND across columns; parents remain as context. No expected effort value or
CSV result schema changes for the redesign.

## Before starting

Ask the owner for **`<BASE_URL>`** and permission to create synthetic validation projects there:
three per width (`VAL-…`, `VAL-…-COPY`, `VAL-…-INTAKE`), six in total, with two baselines in each
original. Hiding them at the end keeps them in the database and in every all-project backup until
the owner decides on a separate purge. The owner may supply the Dell LAN address `https://<site-host>`, the private
Tailscale address `https://<tailnet-host>`, or another server they prepare. This pack's
author used only an isolated server. Do not infer network admission or permission from an address.

Use a current Chromium browser (Chrome or Edge), at 100% zoom. Run the sessions in order at
**1920×1080**, then repeat with a **fresh project** at **1280×720**. These are the browser's content
area dimensions, not the monitor size; ask the facilitator to set them. Allow the same session time
for each width. Record the browser name/version and any different dimensions. Firefox, Safari,
screen readers and personal laptop comfort are not established by this automated rehearsal.

Open **Help (?) → About ScopeΣ** in the app bar → **Technical details**.
Record **Source revision (short)**; **Copy details** provides the full record. If it says
`UNRECORDED`, record that honestly and ask the maintainer for the checkout revision; do not replace
it with the last live revision. A later deploy requires a separate result record.

Copy [the results CSV](v0-manual-validation-results.csv) to the owner's private results folder.
Keep its 20 script rows; make a second copy if running the other width. Fill `tester`, `date`, `base_url`,
`revision_from_about`, `browser_width` (for example `1920x1080`), `result`, `notes` and `evidence_ref`.
Use **Pass / Fail / Blocked / Skipped**. Pass only after doing every required step. For a partial
check, record what was actually tested and use Blocked or Skipped for the unperformed portion.
Record screenshots by script ID, observed values, and any exact error. Never put credentials,
real project data or completed human result sheets in Git. Stop a dependent script if its starting
state is wrong; do not change expected numbers until they happen to fit.

## Data safety and session order

**READ-ONLY** means no application data is saved (browser preferences or report downloads may change).
**WRITES DATA** means the script saves permanent history. View mode does not block all writes:
**Create baseline**, imports, tours and **Create and download backup** can still create data.
Names are browser-local attribution, not a login or permission system.

All writes below belong only to the new `VAL-<date>-<initials>-<width>` project and its `-COPY`
and `-INTAKE` projects. Never use pilot, `DEMO-*`, `TOUR-*` or real projects. Do not start **Guided tour** for these
exercises. Do not restore, purge or change shared settings as a workaround. If a save fails
unexpectedly, capture the message and ask the facilitator before retrying. S2.4 is the deliberate
conflict exception. Each number below assumes the preceding scripts passed.

| Session | Scripts in order | Suggested time per width | Endpoint |
|---|---|---:|---|
| 1 — Prepare and read | S1.1–S1.5 | 55 min | Two packages; VAL-A at 50 expected / 54 quoted h |
| 2 — Edit and preserve history | S2.1–S2.6 | 50 min | VAL-B at 58 expected / 62.8 quoted h |
| 3 — Explain and transfer | S3.1–S3.5 | 50 min | Independent copy; refreshed title and revised choices |
| 4 — Boundaries and cleanup | S4.1–S4.4 | 30 min | Original has 48 / 52.8 h; all three test projects hidden |

Between sessions, note the project code and selected **Change Set**. On a reload/new tab, choose
your project again in the **project switcher** beside the wordmark; a reload may select another
project. Choose **Scope**, clear **Search scope**, use **Clear all** (after the filter chips) if shown, then
**Expand all**. For a write, enter Edit mode. **Choose reason** (or **Change**) in the amber
editing bar opens the Change Set chooser in the Details pane. Select **VAL-CHECK** and
choose **Use Change Set**; **New Change Set** is in the chooser.
Click **Viewing** (accessible name **Viewing: switch to Editing**) to edit; click
**Editing** (**Editing: switch to Viewing**) to return to View. The separate chevron
(**Mode options**) opens the menu. `M` toggles mode when single-key shortcuts are on.
**Help (?) → Keyboard shortcuts** (also `?`) lists `g/G/w/W/e/i` and the browser-local
**Single-key shortcuts** switch. Required fields show a red `*` after the label. Close the Details pane with **Close details** (×).
After each save, wait for **Saved.**, the updated **Snapshot #**, and **Refreshing…** to return to
**Refresh** before opening details. Wait for editing buttons such as **Phases** to become
available. Opening a tab during that refresh can return it to Overview; note this if encountered.

## Session 1 — Prepare and read

### S1.1 — Identify the app and set your name

**READ-ONLY · A-1, E-3, G-1, H-1, H-4 · 5 min.** Start in a fresh browser profile with no saved name.

1. Open `<BASE_URL>`. Read Help (?) → About ScopeΣ → Technical details as above; click **Copy details**, then **Close**.
2. Click **Viewing** in the app bar to switch to **Editing**. If it is disabled because no project exists, click
   **Create project** on the empty screen instead. In **Your name**, type your own test name, then **Save name**.
   Do not copy the automation author's name. Email/initials are optional.
3. On the empty-server route, **Cancel** the blank Create project dialog first.
   Confirm **Editing** appears; switch back to View. No project edit is required here.

Expected: the name dialog is required before Edit; saving the name is local to the browser.
About identifies the actual app, or explicitly says its source was not recorded. No login claim appears.
Evidence: revision/build text, browser version, screenshot of the name requirement; note any copy fallback.
**Pass / Fail / Notes:** fill S1.1 in the CSV.

### S1.2 — Create your test project and its choices

**WRITES DATA · A-1, A-4, E-3 · 20 min.** Use a new unique code; codes and project names cannot be renamed later.

1. Click **Viewing** to switch to **Editing** → project switcher → **New project…**. If the server has no projects, use **Create project** in the
   empty screen instead. Enter **Project code** `VAL-<date>-<initials>-<width>` and **Project name**
   `Manual validation · synthetic` → **Create project**. Write down the code. The new project stays in Editing and opens **Choose a Change Set** in Details, with the notice “Project created. To start editing, choose a Change Set (BOOTSTRAP · Create project is ready), then open Project setup.”
2. In the open chooser select **New Change Set**. Enter **Change Set code** `VAL-CHECK`, **Change reason**
   **Estimation correction**, **Internal reason** `Synthetic manual validation`, and
   **Customer explanation (optional)** `Validation example only` → **Create Change Set**.
3. Create a separate import example for the hide-project check in S4.4 using the committed synthetic
   [example intake file](../../templates/ai-project-intake/example-project-intake-1.0.json)
   (download/save the linked file first; ask the facilitator for it if viewing a printed pack).
   Open the project switcher → **Import project…** → **Project JSON file**: choose it → **Preview import**. Set Project code to your
   code plus `-INTAKE`, Project name `Import example · synthetic` → **Validate changes**.
   Require No blocking errors, read/tick each warning, Internal reason `Synthetic import example`
   → **Import project**. Calculator choices are already available from creating the first project;
   this import is not required to enable estimates. Do not reuse an existing example project. Reselect your **original VAL project**,
   switch to Edit and select VAL-CHECK.
4. Open **Project setup** → **Add tag**: **Tag category** `FEATURE`, **Tag name** `Validation`.
   **Add dimension**: keep **Dimension name** `Machine`, **Dimension key** `machine`,
   **Value selection** `Single-value`. **Add value to Machine**: **Value label** `Cell A`, **Value key** `cell-a`.
5. **Add resource type** three times: **Resource type name / Resource type key** =
   `PLC / plc`, `Service / service`, `Admin / admin`. Click **Save setup**.
6. **Phases** → **Add phase**: **Phase name** `Implementation`, **Phase code** `P1`,
   **Start date** `2026-10-19`, **Phase duration (days)** `10`. Check **End date** `2026-10-30` → **Create phase**.
7. **Add ▾ → Group at top level**: **Title** `Engineering`, **Outline code** `1`. Keep `Manual validation · synthetic` as the parent → **Create item**.
8. Select Engineering, then **Add ▾ → Work package under selection**: **Title** `Control logic`, **Outline code** `1.1`, **Parent group** `1 Engineering`,
   **Contract type** `Effort based`, **Department/Expertise** `Software`, **Status** `PLANNED`, **Machine** `Cell A`, tick **FEATURE: Validation** → **Create item**.
9. Select Engineering, then **Add ▾ → Work package under selection** again: **Title** `Handover notes`, **Outline code** `1.2`,
   **Parent group** `1 Engineering`, **Department/Expertise** `Software`, **Contract type** `Effort based`; leave the other fields at their defaults → **Create item**.

Expected: two leaf packages exist without invented estimates; each save retains Edit and VAL-CHECK.
The group is structural. Evidence: project code, setup choices and the two-package screen.
**Pass / Fail / Notes:** S1.2.

### S1.3 — Save the first estimate

**WRITES DATA · A-4, B-3, E-2, E-3 · 8 min.** S1.2 complete; VAL-CHECK selected.

1. Click **Control logic** → **Create estimate** (or `e` with the package selected). The first estimate has no calculator default; choose **Calculator version** **Direct Hours · 260722-v2**. Later new estimates pre-select the project’s most recently saved editable calculator and focus its first input. If the latest save has mixed calculators or a historical/read-only calculator, choose one explicitly.
2. Set **Direct expected effort · h** `40`, **Commercial mode** **Entered effort + buffer**,
   **Commercial buffer · %** `10` (the fixed % sign is supplied).
3. The first allocation row is added automatically. Confirm **Phase** `Implementation` and **Hours** `40`
   (accessible names **Allocation 1 phase**, **Allocation 1 hours**). Its hours follow expected effort until you edit the hours, add another row or remove it.
4. **Validate calculation** (or Shift+Enter from a single-line input). Read **Proposed calculation**, then **Save estimate** (or Enter from that input). Save needs a current preview; Enter cannot bypass it. Click **Editing** to return to View.

Expected: Control logic is 40 expected, 0 contingency, 4 buffer, 44 quoted h. Project totals show
40 / 44 h and **partial** because Handover notes is unestimated. Allocation uses expected effort, not buffer.
Evidence: proposed totals and saved partial totals. **Pass / Fail / Notes:** S1.3.

### S1.4 — Read scope and calculation context

**READ-ONLY · A-4, B-3, E-1, E-2 · 12 min.** S1.3 complete; stay in View.

1. **Expand all**, then enter `1.1` in **Search scope**. Open **Control logic** and visit
   **Overview**, **Calculation**, **Phases**, **Tags & Dimensions**, **Resources**, **History**.
   Read the saved method/inputs/breakdown; this package has no resource assignment yet.
2. Close details. Open **Engineering**; in **Overview** read the **Whole-group effort** section and its missing-estimate note.
   Close details and clear Search scope. Handover notes has no estimate, not a zero-hour calculation.
   Open **Filters ▾** (or the column header funnels) and filter **Machine** to Cell A and **Features** to
   Validation (clear (Select all), check the value, Apply): only Control logic matches.
   Click **Clear all** to remove column filters; it does not clear **Search scope**. Clear search separately.
3. **Estimates** → **Profile** (accessible name **Calculator profile**) **Direct Hours**. Click **Inputs**, **Components**,
   **Results**, **All**. Read **Expected effort · Direct Hours** and **Quoted effort · Direct Hours**
   in the summary; these totals cover the chosen profile. Scroll horizontally: code/title must remain usable for orientation.
4. Search `Control logic`, choose **Results** → **Export ▾ → Visible rows (.csv)**. Open the CSV in a text viewer:
   it contains Control logic and excludes Handover notes. This is a report, not a backup.
5. Switch to **Scope**; the search remains. Clear it before continuing.

Expected: whole-group known effort is 40 h with one missing estimate. Filtered grid totals count only
matches; details show the whole item. Scope avoids irrelevant calculator input columns.
Evidence: partial group note, calculation method and filtered CSV name. See operator-guide features
“Find and inspect scope” and “Understand a saved calculation”; [quick start](participant-quick-start.md).
**Pass / Fail / Notes:** S1.4; note horizontal-scroll comfort separately from numerical correctness.

### S1.5 — Reject bad input and capture the first complete baseline

**WRITES DATA · B-2, B-3, D-1, E-2, E-5 · 10 min.** S1.4 complete.

1. **Baselines** → **Create baseline**. **Baseline name** `VAL-A` → **Validate project**.
   Handover notes blocks creation; **Confirm creation** stays disabled. **Cancel**.
2. **Scope** → Edit, VAL-CHECK → **Control logic** → **Edit estimate**. Try `-1` in
   **Direct expected effort · h**. The edit is rejected immediately and explained beside the field; Preview and Save stay disabled. Correct it to `40`, then repeat with `1,5`.
   Correct it to `40` again and cancel; discard if prompted. Neither attempt changes the saved estimate.
3. **Handover notes** → **Create estimate** → **Calculator version** **Legacy PSP · 260722-v2**.
   Keep the preset work-package type (Programming logic (per module/sequence)), size M and **Likely effort · no buffer**. Tick **Use approved effort override**.
   Enter **Override effort · h** `10`, **Override reason** `Synthetic validation decision`.
   Confirm **Phase** Implementation and **Hours** `10` in the first allocation row → **Validate calculation** → **Save estimate**.
4. Open Handover notes → **Calculation** and find the explicit override/reason. Close details.
5. **Baselines** → **Create baseline** → Baseline name `VAL-A` (leave Version label blank)
   → **Validate project** → read **Ready at Saved state …** → **Confirm creation**.

Expected: invalid proposals never replace the 40-hour estimate. Project is now complete at
50 expected / 54 quoted h. VAL-A captures that state; creating it does not advance the working sequence.
Evidence: refusal messages, override reason, baseline name/snapshot. This sample does not establish calculator parity.
**Pass / Fail / Notes:** S1.5.

## Session 2 — Edit and preserve history

### S2.1 — Cancel a draft and save only a title

**WRITES DATA · A-2, E-3 · 7 min.** Start at 50 / 54 h; Scope, Edit, VAL-CHECK.

1. Open **Control logic** → **Overview** → **Technical details**. Note its stable scope-item ID.
2. **Edit item** → **Title** `Do not save` → **Cancel** → **Keep editing**. Check the draft remains.
   **Cancel** → **Discard changes**; the saved title remains Control logic.
3. Open Control logic → Edit item. Change only Title to `Control logic reviewed` → **Save item**.

Expected: after saving, the pane returns to item details with **Saved.**; Edit and VAL-CHECK remain active; totals remain 50 / 54 h. Machine, tag, Department/Expertise,
Contract type, status and estimate carry forward. Evidence: stable ID, title, unchanged totals.
**Pass / Fail / Notes:** S2.1.

### S2.2 — Require allocation and a fresh calculation preview

**WRITES DATA · B-2, E-3, E-5 · 7 min.** S2.1 complete.

1. **Control logic reviewed** → **Edit estimate**. Set **Direct expected effort · h** `48`,
   first allocation **Hours** `47` → **Validate calculation**. Save remains blocked.
2. Set allocation Hours `48` → Validate calculation. Save becomes available.
3. Change direct effort to `49`; Save is disabled until a fresh valid preview.
4. Restore direct effort `48` → Validate calculation → **Save estimate**.

Expected: Control logic 48 expected / 52.8 quoted; project 58 / 62.8 h. Evidence: allocation refusal,
preview freshness, final totals. **Pass / Fail / Notes:** S2.2.

### S2.3 — Independent staffing and recorded phase dates

**WRITES DATA · A-1, A-4, E-3 · 12 min.** S2.2 complete; Implementation has 10 working days, from 19 to 30 October.

1. **Control logic reviewed** → **Edit item** → **Add resource requirement**.
   Row 1: Resource `PLC`, Phase `Implementation`, untick **Qualitative only**, **Assignment · %** `20`.
   Add row 2: Resource `Service`, same phase, untick Qualitative only, assignment `200`.
   Add row 3: Resource `Admin`, keep Qualitative only and No phase. **Save item**.
2. Open the item → **Resources**: PLC 0.2 FTE / 14.2 demand h; Service 2 FTE / 142 demand h;
   Admin qualitative (not numeric zero). Close details.
3. **Phases** → **Edit Implementation**. Set **Start date** `2026-11-02` and **Phase duration (days)** `20`. Check **End date** `2026-11-27` → **Save phase**.
4. Reopen item → Resources: PLC 28.4, Service 284 demand h. **Phases** still allocates 48 h.
   Close details → **Plan** → **Recorded phase dates and durations**. Return to Scope.

Expected: 220% combined assignments are valid. Demand follows 20 working days × 7.1 h/day × FTE.
Engineering effort stays 58 / 62.8 h. Plan shows 26 inclusive calendar days and 20 working days. Plan pauses Edit; Scope resumes it. No scheduling/dependency controls are implied.
Evidence: demand before/after and dated Plan. **Pass / Fail / Notes:** S2.3.

### S2.4 — Detect and deliberately resolve a two-tab conflict

**WRITES DATA · A-3, E-3, E-5 · 12 min.** Same project and VAL-CHECK in both tabs; select them explicitly.

1. Open Control logic reviewed → Edit item in **both** tabs before saving either.
2. Tab A: set **Description** `Saved in tab A` → Save item. Tab B: set **Title** `Control logic final`
   → Save item. Read **This item changed while you were editing**.
3. Tab B: **Reload current**. Title returns to Control logic reviewed; Description contains A's save.
4. Keep B's editor open. A: reopen Control logic reviewed → Edit item, set Description
   `Second save in tab A` → Save item. B: set Title `Control logic final` → Save item again.
5. In B's conflict choose **Reapply proposed changes**. Check the proposed title and A's latest
   description together; nothing has saved yet. Click **Save item**.
6. Close B. In A, click **Refresh** in the grid toolbar. **Snapshot #** is in the status bar.

Expected: both stale saves are refused; the reviewed final title and latest description survive.
Effort remains 58 / 62.8 h. Evidence: original/proposed/current conflict table and merged fields.
The full locking/idempotency protocol remains agent evidence. **Pass / Fail / Notes:** S2.4.

### S2.5 — Read the preserved history

**READ-ONLY · A-2, B-3, G-1 · 6 min.** S2.4 complete; return to View if desired.

1. Open **Control logic final** → Overview → Technical details. Compare the stable ID with S2.1.
2. Open **History** → **Expand all** in the Details pane. Find the title/description and 40 → 48 effort changes.
3. Read each Change Set, reason and actor. Open **Unchanged · carried forward** where offered.

Expected: the stable item ID is unchanged, revision IDs differ; successful edits name VAL-CHECK and
your attribution. Cancelled/refused drafts are not successful revisions. Older-history limits may
not occur in this small project; record “not encountered”. Evidence: one before/after entry and ID comparison.
**Pass / Fail / Notes:** S2.5.

### S2.6 — Capture the second baseline and refuse a duplicate

**WRITES DATA · D-1 · 6 min.** S2.5 complete, no other editor saving.

1. Close details → **Baselines** → Create baseline. Name `VAL-B`, Version label blank
   → Validate project → Confirm creation.
2. Open Create baseline again; name `Duplicate` → Validate project. Read the existing-sequence
   message and disabled Confirm creation → Cancel.

Expected: VAL-B is 58 / 62.8 h; VAL-A stays 50 / 54 h. No duplicate snapshot is created.
Evidence: baseline names, snapshot numbers, duplicate refusal. **Pass / Fail / Notes:** S2.6.

## Session 3 — Explain and transfer

### S3.1 — Reconcile the baseline comparison

**READ-ONLY · D-2, E-1 · 10 min.** VAL-A and VAL-B exist; no working changes needed.

1. Baselines tab: **Baseline A** VAL-A, **Baseline B** VAL-B. In **Metric** (accessible name
   **Comparison metric**) select each row below; require **The change adds up exactly** each time.

   | Metric | B minus A, h |
   |---|---:|
   | Expected effort | +8 |
   | Contingency | 0 |
   | Expected effort plus contingency | +8 |
   | Commercial buffer | +0.8 |
   | Quoted effort | +8.8 |

2. Return to Expected effort → **View all contributions** (in the comparison reconciliation strip). In the
   details pane find the signed saved amounts and **Exact match** → **Close contributions** (×) or **Close** in the footer. Visit **Work packages**, **Components**, **Phases**,
   **Resources**, **Change Sets**, then **Summary**.
3. **Group comparison** → **Tags (overlapping)**: read “An item can have more than one tag, so these rows overlap. Do not add them together.”
   Restore **Hierarchy branch**.
4. Reverse A/B: expected delta is −8. Set both to VAL-A: 0. Restore VAL-A → VAL-B.

At the specified desktop/laptop sizes, scroll comparison content inside its card. At 560 px
height or less, or below 640 px width, scroll the Baselines content column instead; the card
grows with its content so controls and tables remain reachable.

Expected: Control logic accounts for the +8 effort; resource demand is a separate comparison.
Evidence: five deltas and one contribution ledger. This fixture has no move; use the existing
[comparison task cards](comparison-tasks.md) and facilitator [answer keys](answer-keys.md) for the
read-only moved/renamed cases when the owner supplies their checked dataset. Do not create those
cases in existing DEMO projects. **Pass / Fail / Notes:** S3.1.

### S3.2 — Read and download reports

**READ-ONLY · D-3, H-4 · 10 min.** VAL-A → VAL-B, Expected effort.

1. **Export ▾ → Download comparison report (.md)**. Open the Markdown file in a text viewer: same pair/project,
   58 − 50 = 8 h (the file shows six decimals, e.g. `58.000000 h`) and **Reconciliation: PASS**. It is internal evidence, not a backup.
2. **Export ▾ → Open customer report (new tab)**. In the new tab read “Expected effort increased by 8 h, from 50 h to 58 h.”
3. **Branch depth** → **All levels** → **Apply options**. Tick **Include internal reasons** → Apply options;
   read Synthetic manual validation. Untick it → Apply options for a customer copy.
4. **Print or save as PDF**. In the browser print dialog select PDF, turn off **Headers and footers**
   (usually under More settings), save and open it. Check totals and page breaks; the toolbar and URL
   must not appear in the print. Browser print labels vary; record your actual ones.
5. **Download Excel (.xlsx)**. Open it in your spreadsheet program and compare 50, 58, +8.
   Record program/version and any layout problem. Close the report tab.

Expected: all outputs agree; the customer report omits internal IDs and reasons unless requested.
Evidence: filenames, total comparison, PDF/spreadsheet rendering observations. Automated rehearsal
checked the downloads, page options, the print button and print layout; it did **not** open the browser print dialog,
a PDF viewer or a spreadsheet program.
**Pass / Fail / Notes:** S3.2; use Blocked if you cannot inspect either format, and say which.

### S3.3 — Export and import an independent copy; refuse a bad file

**WRITES DATA · C-2, C-3, E-5 · 10 min.** Original project at 58 / 62.8 h; a plain-text editor is available.

1. Scope → **Export ▾ → Project file (.json)** in the grid toolbar. Keep this JSON unchanged as `before-refresh.json`.
   This exports working state only, without baselines/history; it is not a backup.
2. Edit → project switcher → **Import project…** → **Project JSON file**: select that download → **Preview import**.
   Read **Project code already exists** under **Errors block import**; no duplicate is silently renamed.
3. Set Project code to your original code plus `-COPY`, Project name `Validation copy · synthetic`
   → **Validate changes**. Read **No blocking errors.** and each warning; tick each only after reading it.
   Set Internal reason `Synthetic transfer validation` → **Import project** in the dialog.
4. Record the copy code. It is selected in View at 58 / 62.8 h. Open Baselines: it has no
   baselines. The imported Change Set is closed; future manual edits require another Change Set.
5. Return to Scope, select the **original** project, enter Edit. In a text editor save a file
   named `invalid.json` containing only `{`. Open the project switcher → **Import project…** → choose it → Preview import.
   Read **File must be valid JSON.** → Cancel → Discard changes if asked.

Expected: independent copy, no inherited history/baselines, no project created by the invalid preview.
Evidence: preview errors, copy code/totals/empty baseline library. Technical formula/locale and stale
preview coverage remains agent evidence. **Pass / Fail / Notes:** S3.3.

### S3.4 — Apply one reviewed refresh

**WRITES DATA · C-3, A-2 · 10 min.** Original selected; unchanged `before-refresh.json` from S3.3.

1. Make a copy of that file in a plain-text editor. Use Find for `Control logic final` and replace only
   those words with `Control logic refreshed`; keep the quotation marks and commas, and save as plain
   text with a `.json` name. Keep every other value, especially the **source** block, unchanged.
2. Original project, Edit → project switcher → **Refresh from file…** → **Project refresh JSON file**: choose the edited
   copy → **Preview refresh**. Require **1 change**, a title change only, and unchanged totals.
3. Read and acknowledge every warning, including the starting-point/plausibility warning. If the
   change list differs, Cancel and mark Blocked. Internal reason `Synthetic title refresh` → **Refresh project**.
4. Open Control logic refreshed → History; find the refresh reason. Close details → **Export ▾ → Project file (.json)** again;
   keep this fresh file as `before-vocabulary.json` for S3.5.

Expected: original identities remain; one closed refresh Change Set, 58 / 62.8 h. Future manual edits
use VAL-CHECK. Never refresh from another project's export. Missing items would be retired;
a wrong/edited source base can overwrite edits. See accepted refresh limits.
Evidence: reviewed one-change preview, saved notice/history. **Pass / Fail / Notes:** S3.4.

### S3.5 — Revise choices without rewriting baselines

**WRITES DATA · A-2, C-3 · 10 min.** S3.4 complete; original project, Edit, VAL-CHECK.

1. Toolbar **Project setup** → **Rename** beside Cell A (accessible name **Rename Cell A**).
   **New name** `Cell North` → **Save name**.
2. Toolbar **Project setup** → **Retire** beside Validation (accessible name **Retire Validation**).
   Read the warning → tick **I understand this cannot be undone.** → **Retire choice**.
3. Open Control logic refreshed → Tags & Dimensions: Cell North and **Validation · Retired** remain attached.
4. Close details → project switcher → **Refresh from file…** → choose `before-vocabulary.json` → Preview refresh.
   Read **Project vocabulary was renamed or retired after the base**; Refresh project stays disabled.
   Cancel → Discard changes.
5. Baselines → Summary → Group comparison **Machine**; untick **Changed only**.
   VAL-A/VAL-B still show Cell A. Return to Scope.

Expected: current choices change without changing effort or old baseline names. Export again before
any future refresh. Evidence: current/old names and refused stale vocabulary file.
See operator-guide “Rename or retire a project choice”. **Pass / Fail / Notes:** S3.5.

## Session 4 — Boundaries and cleanup

### S4.1 — Retire a reviewed test item

**WRITES DATA · A-2, D-1 · 8 min.** Original project 58 / 62.8 h, Edit, VAL-CHECK. Terminal, test data only.

1. Handover notes → **Retire item**. Read the list: exactly this one scope item and its one estimate.
   Confirm retirement must be disabled. **Cancel** first.
2. Reopen Retire item; tick **I reviewed every listed item and understand that retirement cannot be undone.**
   → **Confirm retirement**. If any other item is listed, stop.
3. Handover notes disappears; the nearest surviving ancestor is selected and working totals become 48 / 52.8 h.
   Baselines, VAL-A → VAL-B with **Metric** Expected effort: the headline delta is still +8. Return to Scope.

Expected: working retirement does not rewrite the baselines. No undo/unretire is offered.
Evidence: impact list and unchanged baseline delta. **Pass / Fail / Notes:** S4.1.

### S4.2 — Keyboard, help and an empty result

**READ-ONLY · E-1, E-4, E-5 · 10 min.** Original project; no unsaved draft.

1. In Edit open Control logic refreshed → Edit estimate. Tab to the `?` beside **Commercial buffer · %**
   (accessible name **Help: Commercial buffer · %**). Read **Expected input**, press Escape; help closes.
   Cancel without changing fields, then switch to View.
2. Search scope `no-such-validation-item`. Read the empty-result message; clear search.
3. Tab to the scope grid, use Down then Enter to open details. Check visible focus and tab names.
   Focus moves to the active pane tab; Escape closes details while focus is inside the pane and only while viewing.
   Press **F6** to cycle app bar → tabs → messages → toolbar → grid → pane → status bar.
   Header help appears on hover/focus; **Alt+Down** on a filterable column header opens its checklist.
   Confirm meaning is given in text (Group/Work package labels and the totals
   wording), not just color. Changed/Added labels are on the Baselines screen (seen in S3.1).
4. Open **Settings** (gear) → **Theme**, choose **Dark**, then **Light**. Close the menu with Escape. Check readable labels, focus and reachable controls
   at this width, including horizontal grid scrolling. Note any clipping or awkward navigation.

Expected: recovery from empty search is clear, keyboard actions work, help needs no saved edit.
Evidence: empty-state wording, focus/contrast observations and screenshot if a problem occurs.
This is a bounded keyboard check, not accessibility certification. Loading/server-failure/retry paths
need the technical evidence listed below; do not disconnect the server to manufacture a failure.
**Pass / Fail / Notes:** S4.2.

### S4.3 — Understand the all-project backup boundary

**READ-ONLY · F-1, H-4 · 5 min.** All drafts closed; no backup capture authorized by this script.

1. Open **Settings** (gear) → **Download backup**; read the scope, saved/unsaved-work and same-device warnings.
2. Locate **Create and download backup**, but leave it untouched. Click **Close backup dialog**.

Expected: a backup covers **all projects**, history and baselines; opening/closing creates no archive.
An export/report is not a restorable database. An actual backup download also leaves files on the
server; retention/removal is the owner's responsibility, not automatic cleanup. A completed download
alone proves neither restore nor off-device protection. Evidence: dialog warnings and that no capture
was made. Actual owner-led copy/restore work follows [L-5](launch-checklist.md#l-5--d-081-off-device-copy-and-restore-drill).
**Pass / Fail / Notes:** S4.3.

### S4.4 — Hide the test projects

**WRITES DATA · A-2, G-1 · 7 min.** No unsaved work; record results before cleanup.

1. In the project switcher select your `VAL-…-INTAKE` → click Viewing to switch to Editing → reopen the project switcher → **Hide from project list…** → read “Nothing is deleted and the project stays open.”
   → **Hide project**. Switch to View.
2. Repeat for `VAL-…-COPY`, then the original `VAL-…`. The selected hidden project remains open; that is expected.
3. Open the project switcher and turn **Show hidden projects** on to find all three again. Choose
   **Visibility history** for the selected project and check your name. Leave all three hidden and return to View.

Expected: **Hidden** appears on the project switcher and in the status bar; data/history remain.
The switcher offers **Unhide** for a hidden project.
Evidence: all three codes and visibility records. **Pass / Fail / Notes:** S4.4.

**Purge is an owner decision, outside these scripts.** Only a hidden project can be purged, through
Help (?) → About ScopeΣ → **Super admin**, the **Admin password** gate and **Enter super admin**. The owner reviews
**Purge…**, **Type the exact project code**, **Purge permanently**, then **Purge log**, and leaves with
**Leave super admin**. A full backup is created and verified first. The shared super-admin password
is not individual authentication. If unconfigured, `/admin` says **Super admin is not configured on
this server**. Do not set a password or purge to complete this pack. This run observed the disabled
page and checked the enabled-gate wording in source only. Follow the owner's separate decision and
[operations instructions](../../11_OPERATIONS_BACKUP_AND_SECURITY.md#super-admin-password-install-time-adr-053).

## Owner and agent evidence — not extra tester scripts

A browser sample cannot prove the full technical criterion. Bring the indicated record to the owner;
do not mark a criterion met merely because a related sample passed.

| Entry | IDs | What to inspect or decide |
|---|---|---|
| O1 — Integrity and calculation proof | A-2, A-3, A-4, B-1, B-2, B-3, C-1, C-2, C-3, D-1, D-2, G-1, G-2 | Agent evidence: inspect each row's linked tests/review in acceptance §2, including write-protocol evidence. UI samples do not prove UUID generation, isolation, immutability, locks, timeout, receipt replay, every calculator/locale/formula boundary or exact legacy mapping. Preserve approved M3/M5 evidence; do not rerun real source writes for this pack. Purge privileges and backup-first atomicity need the technical purge tests, not just visible gates. |
| O2 — Original reference | B-4 | Owner supplies the original non-censored workbook and domain interpretation; agent fingerprints, maps and compares in isolation. Review acceptance §3; keep PENDING_REFERENCE until evidence exists. |
| O3 — Recovery and operations | F-1, F-2, F-3, F-4, F-5 | Inspect acceptance §4 and actual receipts/logs. **F-3 goes to launch checklist L-5**, off-device medium, retrieval/restore and mandatory human inspection; this must precede pilot approval. F-4: owner fills L-6 policy fields, alternate/pause rule, destination, custody/keys, recovery host, retention and real checkpoint logs. F-2: attended recovery/cutover/rollback and replacement-host limits. F-5: deployment probes/image retention and L-13a notification target/test. S4.3 closes none of these. |
| O4 — Exposure and advisories | G-3, G-4 | Owner confirms actual allowed devices/networks, F-20 and residual acceptance using acceptance security rows. Include private Tailscale admission under [ADR-069](../../adr/ADR-069-private-tailscale-access.md); a successful isolated page proves no network boundary. Agent refreshes production/tooling/image advisory evidence for the chosen release; owner decides residuals. |
| O5 — Release, review and instructions | A-1, E-4, E-5, H-1, H-2, H-3, H-4, H-5, H-6 | Compare frozen scope, subsequent diff and release/documentation rows. H-1 now records clean `376cc7e` source/images/schema; H-2 has its exact clean gate and official two-width acceptance collection bound to `376cc7e`, but still requires actual release-candidate selection and applicable binding. H-3 requires independent reviews. H-4: check affected operating/user instructions and L-9/L-9a; this pack has no human end-to-end result yet. E-4 retains screen-reader/axe limitations; E-5 now has failure/loading/retry regressions in the clean `376cc7e` gate, with owner clarity judgment still pending. H-5 records all remaining limitations. **H-6 is the owner's explicit, dated final V0 decision**, separate from pilot approval or a gate PASS. |
| O6 — Pilot evidence and value | E-6, I-1, I-2, I-3 | Only authorized real use can establish normal-laptop comfort, correct comprehension, friction and value. Follow [comparison tasks](comparison-tasks.md), facilitator-only [answer keys](answer-keys.md), [measurement sheet](measurement-sheet.md) and acceptance §7. Owner sets people/dates/targets/cap and signs authorization after launch gates. Record actual timing, correctness, support/costs and limits; Set S has no Excel comparator. I-3 needs explicit continue/change/stop, then a separate H-6 decision. Automation is not pilot evidence. |

## Coverage of all 38 acceptance IDs

A script supplies only the human-observable portion. “Owner/agent evidence” refers to O1–O6 above.

| ID | Script(s) or owner/agent evidence |
|---|---|
| A-1 | S1.1, S1.2, S2.3; O5 |
| A-2 | S2.1, S2.5, S3.4, S3.5, S4.1, S4.4; O1 |
| A-3 | S2.4; O1 |
| A-4 | S1.2, S1.3, S1.4, S2.3; O1 |
| B-1 | Owner/agent evidence O1 |
| B-2 | S1.5, S2.2; O1 |
| B-3 | S1.3, S1.4, S1.5, S2.5; O1 |
| B-4 | Owner/agent evidence O2 |
| C-1 | Owner/agent evidence O1 |
| C-2 | S3.3; O1 |
| C-3 | S3.3, S3.4, S3.5; O1 |
| D-1 | S1.5, S2.6, S4.1; O1 |
| D-2 | S3.1; O1 |
| D-3 | S3.2 |
| E-1 | S1.4, S3.1, S4.2 |
| E-2 | S1.3, S1.4, S1.5 |
| E-3 | S1.1, S1.2, S1.3, S2.1, S2.2, S2.3, S2.4 |
| E-4 | S4.2; O5 |
| E-5 | S1.5, S2.2, S2.4, S3.3, S4.2; O5 |
| E-6 | Owner/pilot evidence O6 |
| F-1 | S4.3; O3 |
| F-2 | Owner/agent evidence O3 |
| F-3 | Owner/agent evidence O3 → L-5 |
| F-4 | Owner evidence O3 → L-6 |
| F-5 | Owner/agent evidence O3 |
| G-1 | S1.1, S2.5, S4.4; O1 |
| G-2 | Owner/agent evidence O1 |
| G-3 | Owner evidence O4 |
| G-4 | Owner/agent evidence O4 |
| H-1 | S1.1; O5 |
| H-2 | Owner/agent evidence O5 |
| H-3 | Owner/agent evidence O5 |
| H-4 | S1.1, S3.2, S4.3 and this complete route; O5 |
| H-5 | Owner/agent evidence O5 |
| H-6 | Owner evidence O5 |
| I-1 | Owner/pilot evidence O6 |
| I-2 | Owner/pilot evidence O6 |
| I-3 | Owner/pilot evidence O6 |

## Script verification record

Prepared and rehearsed **2026-11-04**, checkout HEAD
**`8da62db41947148baf71cd9f4c722d9094ad17e8`**, branch `task/manual-validation-pack`.
The isolated development app's About shows **UNRECORDED**, with unknown dirty metadata;
this is not a recorded release build. Application code is identical to the live revision `e7cdba1` (only documentation differs);
no live URL/API was used. Labels may drift on later revisions.

The walk-through evidence and limitations
records each script at 1920×1080 and 1280×720, including partial/label-only coverage.
Human results deliberately remain empty in the CSV. Use the operator guide for teaching,
this pack for a reproducible check, and the acceptance pack for the owner's evidence review.

Before running examples, replace angle-bracket placeholders with the installation values
kept in the private site record (available to the operator).

Site-specific values for the production installation are kept in the private site record (SITE_PRIVATE.md in the private repository)
