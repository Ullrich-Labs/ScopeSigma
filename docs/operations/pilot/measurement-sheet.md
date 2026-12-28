# Measurement sheet

**DRAFT template. Leave the CSV files blank in Git.** After authorization, copy
[observations.csv](observations.csv) and [support-log.csv](support-log.csv) into the
approved private pilot folder and fill the copies. They record the plan's measures: time,
completion, confusion and support effort ([INTERNAL_PILOT_PLAN.md](../INTERNAL_PILOT_PLAN.md#prepare-comparable-tasks-and-measurements)).
The plan's summary templates stay in use: roll up into
`docs/templates/pilot_measurements.csv` and `docs/templates/pilot_investment_and_value.csv` as
described below.

## observations.csv — one row per participant, round, task and method

The file is pre-filled with 36 rows: P1–P3 × round 1–2 × Task 1–3 × two methods. Delete
the P3 rows if only two people take part. Method order is counterbalanced as the plan
requires: P1 and P3 start round 1 with ScopeΣ, P2 starts with the current method, and
round 2 reverses each person's order. With three participants ScopeΣ goes first more
often in round 1; note this in the review.

| Column | How to fill it |
|---|---|
| `observation_id` | Pre-filled, unique: participant-round-task-method (`SD` ScopeΣ, `CM` current method) |
| `case_id` | Replace `?` with the case set: `T1-S1`, `T2-R2` … ([comparison-tasks.md](comparison-tasks.md)) |
| `method` | `SCOPESIGMA` or `CURRENT`. Name the actual comparator in `notes` if it is not the Excel workbook |
| `method_order` | Pre-filled 1 or 2 |
| `sample_date`, `start_time`, `end_time` | ISO date, local wall-clock time `HH:MM` |
| `active_minutes` | **Time.** Start when the card and ready starting screen are handed over; stop when the answer is submitted. Decimal minutes to 0.1. Exclude interruptions |
| `interruption_minutes` | Time the session was paused for something unrelated to the task |
| `outcome` | **Completion.** `CORRECT`, `INCORRECT`, `INCOMPLETE` (stopped or ten minutes), `NOT_COMPARABLE` (starting data differs from the key; a setup issue), `NOT_AVAILABLE` (no current-method equivalent, e.g. Task 3 with option A or any Set S case) |
| `wrong_or_missing_elements` | Which required answer elements were wrong or missing (answer-keys.md) |
| `assistance_count`, `assistance_minutes` | **Support effort in the session.** Each prompt, hint or answered question from the facilitator, and the time it took |
| `confusion_count`, `confusion_notes` | **Confusion.** Each distinct moment the participant says they are unsure of a term, label or next step, or follows a wrong path for more than about 30 seconds. Quote the term in the participant's words |
| `usability_rating_1_5` | Participant's rating: 1 very difficult … 5 very easy. Put the reason in `notes` |
| `exception_minutes`, `rework_minutes` | Exception handling and rework for this method, not included in `active_minutes` (plan) |
| `exception_count` | Number of separate exceptions (errors, conflicts, failed saves, setup faults) in this attempt |
| `window_size` | For example `1440x900`. Keep it the same for both methods of a pair |
| `candidate_revision` | Live revision: **About** → **Technical details** → **Source revision (short)** |
| `snapshot_or_pair` | ScopeΣ **Snapshot #**, or the A/B pair (for example `#9/#22`) for Task 3 |
| `notes` | Order effects, prior experience, case-complexity differences, comparator name, issue IDs |

Write longer observations in the plan's companion note format (plan, "Private findings
log and failure reporting") and reference them in `notes`.

## support-log.csv — support effort outside task timing

One row per support activity. In-session help stays in `observations.csv`; do not log it
twice.

| Column | How to fill it |
|---|---|
| `support_id` | Unique, for example `S-001` |
| `date`, `person_alias` | Who gave or received the support (alias or operator role) |
| `category` | `SETUP`, `TRAINING`, `INCIDENT`, `BACKUP_CHECKPOINT`, `RESTORE_DRILL`, `MAINTENANCE`, `OTHER` |
| `minutes` | Actual minutes |
| `description` | What happened; no credentials, connection strings or source data |
| `linked_observation_id` | If it relates to a task row |
| `severity` | `stop`, `blocks task`, `friction` or `none` (plan severity scale) |
| `follow_up_owner`, `follow_up_status` | Who follows up, and `open` or `closed` |

## Roll-up for the review

1. **Summary per task and method.** Run this on the private copy (Python 3, no packages).
   It counts completed and correct answers, median and range of minutes for correct
   answers, assistance minutes and confusion counts, and paired differences only where
   both methods were answered correctly.

   ```python
   import csv, statistics, sys
   from collections import defaultdict
   rows = [r for r in csv.DictReader(open(sys.argv[1], newline=""))
           if r["outcome"] not in ("", "NOT_AVAILABLE", "NOT_COMPARABLE")]
   groups = defaultdict(list)
   for r in rows:
       groups[(r["task"], r["method"])].append(r)
   print("task,method,n,completed,correct,median_min_correct,range_min_correct,assist_min,confusion")
   for (task, method), items in sorted(groups.items()):
       done = [r for r in items if r["outcome"] in ("CORRECT", "INCORRECT")]
       ok = [float(r["active_minutes"]) for r in items if r["outcome"] == "CORRECT"]
       print(",".join(map(str, [task, method, len(items), len(done), len(ok),
           statistics.median(ok) if ok else "", f"{min(ok)}-{max(ok)}" if ok else "",
           sum(float(r["assistance_minutes"] or 0) for r in items),
           sum(int(r["confusion_count"] or 0) for r in items)])))
   pairs = defaultdict(dict)
   for r in rows:
       pairs[(r["participant_alias"], r["round"], r["task"])][r["method"]] = r
   print("participant,round,task,current_minus_scopesigma_min")
   for key, p in sorted(pairs.items()):
       if all(m in p and p[m]["outcome"] == "CORRECT" for m in ("CURRENT", "SCOPESIGMA")):
           print(",".join(key) + "," + str(round(float(p["CURRENT"]["active_minutes"])
                 - float(p["SCOPESIGMA"]["active_minutes"]), 1)))
   ```

   Save it privately as `summary.py` and run `python3 -I summary.py observations.csv`.
   Report `NOT_COMPARABLE` and `NOT_AVAILABLE` counts separately by hand.
2. **`docs/templates/pilot_measurements.csv`** (plan). Add one row per participant, round and
   task. In that template the existing rows put the workflow code in `measurement_id`; the
   plan also asks for a unique ID per row. Convention: `measurement_id` = workflow code plus
   the observation ID without method suffix (for example `SCOPE_LOOKUP-P1-R1-T1`),
   `workflow` = the template's description for that code (for `SCOPE_LOOKUP`, which has no
   template row, use "Find scope and answer a daily question"), `operator` = participant
   alias, `baseline_a_id` and `baseline_b_id` = the A/B pair for Task 3, `excel_minutes`
   and `scopesigma_minutes` = the two `active_minutes` values. If only one method had
   exception or rework minutes, put them in `exception_minutes` / `rework_minutes` and name
   the method in `notes`. If both did, add a second row so each total stays attributable to
   one method (plan). `exception_count` comes from the same method's observation row. Put both outcomes in `notes`. Leave the existing import, conflict and
   restore rows blank or mark them not performed.
3. **`docs/templates/pilot_investment_and_value.csv`.** Sum `support-log.csv` minutes by
   category into the setup/training and support rows, in hours. Without an agreed
   currency and rates, report hours only.
4. **Review content** (plan): sample counts, completion and correctness, paired time
   differences, median and range by task and method, total support, exception and rework
   effort, anonymized usability problems and unresolved limitations. Do not extrapolate an
   annual benefit and do not claim statistical significance.
