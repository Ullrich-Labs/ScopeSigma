# Pilot boundary proposal

**DRAFT. Fill in every `«OWNER: …»` field. Nothing is chosen until you sign the
authorization page.** This proposal covers the "Pilot boundary"
launch gate in [INTERNAL_PILOT_PLAN.md](../INTERNAL_PILOT_PLAN.md#decisions-and-launch-gates):
one approved project/dataset, eligible tasks, allowed changes, host, two-week dates and
review date.

## 1. Project and dataset

The pilot measures whether ScopeΣ answers three questions faster and more clearly
than the current method (normally the Excel workbook). A timed **paired** comparison
needs the same data in both methods. Today only one live project has an Excel
counterpart. Choose one option:

| Option | Project | Excel counterpart | Paired tasks possible | Setup work and risk |
|---|---|---|---|---|
| **A** | Existing `«LIVE-PROJECT»` (censored workbook import, baselines `«BASELINE-A»` and `«BASELINE-B»`) | The supplied censored workbook, opened read-only. It matches baseline A only | Task 1 and Task 2: yes. Task 3: no Excel equivalent of B, so ScopeΣ time only (the plan allows this) | No import. **Read-only**: the plan forbids editing exercises in this project. Its B changes are approved rehearsal exercises, not customer changes. Original-source validation is still `PENDING_REFERENCE` (ADR-024) |
| **B** | A new real project imported from its workbook (no longer possible: workbook import retired by D-167 / ADR-089) | That workbook, opened read-only | All three tasks if a real earlier/later workbook pair exists for Task 3; otherwise Task 3 is ScopeΣ time only | Needs a separately reviewed setup scope (plan: "Any new pilot project or import requires a separately reviewed setup scope"). Depends on importer robustness (T1, D-108) and on whether the workbook imports cleanly. Import is one-time: later workbook edits are not synchronized. The shipped refresh import (W3-8, D-110) reads an edited ScopeΣ export, not a workbook; workbook refresh is deferred (manual interim path: ADR-056 decision 1, item 5; limits: handoff "Known limitations") |
| **C** | Synthetic `DEMO-LINE`, `DEMO-REVIEW`, `DEMO-M5` only | None | None. ScopeΣ time only; no before/after comparison | No setup. Fully keyed answers in [answer-keys.md](answer-keys.md). Tells you about usability, not about time saved on real work |

Preparer's suggestion, not a decision: option A for the timed tasks, with the option C
cases kept for the untimed orientation case and a facilitator dry run. Option A is the
only option that gives a paired comparison without new import work. Its trade-off is
that it is read-only, uses a censored rehearsal dataset, and Task 3 has no Excel side.

- Chosen option: `«OWNER: A / B / C»`
- Project code and name as shown in **PROJECT**: `«OWNER»`
- Excel comparator (file name, version, read-only copy location in the private folder): `«OWNER»`
- Option B only, setup scope reference and reviewer: `«OWNER»`
- Live project `«SECOND-LIVE-PROJECT»`: purpose unconfirmed in the records. Keep, hide or purge: `«OWNER»`

## 2. Participants and roles

Two or three internal participants (plan). Use aliases here; keep real names in the
private session log.

| Alias | Role | Prior ScopeΣ familiarity | Prior workbook familiarity | Own device and browser |
|---|---|---|---|---|
| P1 | `«OWNER»` | `«none / some / high»` | `«none / some / high»` | `«device, Chromium-based browser»` |
| P2 | `«OWNER»` | | | |
| P3 (optional) | `«OWNER»` | | | |

- Facilitator (times sessions, holds answer keys): `«OWNER»`
- Domain reviewer (selects and checks real-project cases, plan "Prepare comparable tasks"): `«OWNER»`
- Operator (health and backup checks before sessions, PILOT_RUNBOOK): `«OWNER»`
- Accountable roles still open in [15_DELIVERY_AND_PILOT_CONTROLS.md](../../15_DELIVERY_AND_PILOT_CONTROLS.md#accountability):
  estimator/domain owner, technical owner, project lead, controller, sponsor, backup
  alternate (or the rule "pause the pilot when the owner cannot cover"): `«OWNER»`

## 3. Eligible tasks

| Task | Eligible | Notes |
|---|---|---|
| Task 1, find scope and answer a daily question | `«yes/no»` | Read-only |
| Task 2, review an estimate and explain its inputs | `«yes/no»` | Read-only |
| Task 3, explain a branch change between saved baselines | `«yes/no»` | Read-only; needs an existing coherent A/B pair |
| Optional observation, one real authorized item update | `«yes/no»` | Only in a dedicated pilot project (option B), never in `«LIVE-PROJECT»` or a `DEMO-*`/`TOUR-*` project |

Not eligible during this pilot: imports, new projects, project hiding or purge, backup
restore onto the working database, baseline creation, phase and resource setup, and any
deferred feature. Participant feedback does not authorize implementation (plan).

## 4. Allowed changes (writes)

The paired tasks need no writes. Choose one:

- [ ] **None.** Participants stay in View mode. Only the operator writes (backup
  checkpoints, the hiding done during launch preparation).
- [ ] **Named title corrections only**, in the dedicated pilot project `«code»`, each listed
  with its exact old and new title, Change Set code `«code»` and responsible reviewer `«name»`.
- [ ] **Other, listed exactly:** `«OWNER»`

Every write needs a saved **Your name** profile (D-097). Names are attribution, not
authentication (`LOCAL_UNVERIFIED`).

## 5. Host and candidate

- Host: the Dell Linux runtime, `https://<site-host>/`, trusted LAN only
  (D-079/D-080, ADR-039). No other network, guest Wi-Fi or internet exposure.
- Candidate revision at pilot start (**About** in the header → **Technical details** → **Source revision (short)**, or "rev …" in the page footer): `«compute at setup»`
- Deploys during the pilot: `«OWNER: none except fixes for a stop issue / normal D-093 shipping»`.
  A deploy changes the system under test; record its revision against later sessions.
- Recommended browser: a current Chromium-based browser (Chrome or Edge). Automated
  browser tests run in Chromium only.
- Window size per participant (keep the same for paired observations): `«1440 × 900 / 1280 × 720 / other»`

## 6. Two-week schedule template

Working days. Times per participant are the plan's planning allowances, not budgets.

| Day | Date | Activity | Time per participant | Done |
|---|---|---|---:|---|
| 0 | `«date»` | Launch checklist complete; authorization signed; first Policy A checkpoint | — | [ ] |
| 1 | `«date»` | Orientation with the quick start; untimed familiarization case (answer-keys.md, case F-0) | 15 min | [ ] |
| 2 | `«date»` | Orientation for a participant who missed day 1; first round may start | 15 min | [ ] |
| 2–5 | `«dates»` | Round 1: Task 1, 2 and 3, case `-1` of each, once per method, order per the measurement sheet | 40–60 min | [ ] |
| 6–9 | `«dates»` | Round 2: case `-2` of each task, method order reversed | 40–60 min | [ ] |
| 10 | `«date»` | Review: results, operating effort, continue / change / stop | 20 min | [ ] |

Session slots: `«OWNER: participant × date × time»`. Policy A: a checkpoint before first
use, after each session and at most four hours apart during active work.

## 7. Review date and targets

- Review date (day 10): `«OWNER»`. The pilot does not extend automatically.
- Staff-time allowance and remaining investment cap (`docs/templates/pilot_investment_and_value.csv`, CONTROL rows): `«OWNER»`
- Measurable workflow targets, set before launch (examples to replace, not proposals):
  - Task 1: `«x»`% correct in ScopeΣ and median ScopeΣ time `«≤ y»` min.
  - Task 2: `«x»`% correct; participants can name inputs, outputs and any override.
  - Task 3: `«x»`% correct net branch change and material contributors.
  - Support: total facilitator help `«≤ z»` min per participant per round.
- Decision recorded at review: **continue**, **change the bounded pilot**, or **stop**
  (plan, "Stop criteria and exit decision"). A pilot review never implies V0 release approval.

Before running examples, replace angle-bracket placeholders with the installation values
kept in the private site record (available to the operator).

Site-specific values for the production installation are kept in the private site record (SITE_PRIVATE.md in the private repository)
