from concurrent.futures import ThreadPoolExecutor
import argparse
from contextlib import redirect_stdout
from io import StringIO
from itertools import permutations
import json
import os
from pathlib import Path
import runpy
import shlex
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch


HERE = Path(__file__).resolve().parent
BASE = "a" * 40
HEAD = "b" * 40
SOURCE = "c" * 40
MOVED = "d" * 40
MISSING_REPLACEMENT = "e" * 8
HANDOFF = "docs/DEVELOPMENT_HANDOFF.md"
HANDOFF_HEADER = "# Development handoff — current state (2026-11-18)"
NEXT_FREE = "Next free: migration `0026` (`0025` is used), D-175, ADR-094 (D-174 / ADR-093)"


def change_pass(base):
    return f"change PASS · 87 s · 3,232 unit · 44 browser · base {base[:12]}"


class GateCheckTest(unittest.TestCase):
    def setUp(self):
        self.wave = runpy.run_path(str(HERE / "wave"))["check_gate"].__globals__
        self.statuses = {}
        self.tier = "change"
        self.records = subprocess.CompletedProcess([], 0)
        self.enterContext(patch.dict(self.wave, {
            "github_repository": lambda _url: "example/repo",
            "latest_gate": lambda _repo, sha: self.statuses.get(sha, {}),
            "gate_tier": lambda *_args: self.tier,
            "release_tag": lambda _head: "",
            "git": lambda _arg, option, *_rest: {
                "--local": "https://github.com/example/repo.git",
                f"--disambiguate={BASE[:12]}": BASE,
                f"--disambiguate={SOURCE[:12]}": SOURCE,
                f"--disambiguate={MOVED[:12]}": MOVED,
            }[option],
            "ancestor": lambda older, newer: (older, newer) == (SOURCE, HEAD),
            "command": lambda *_args, **_kwargs: self.records,
        }))

    def status(self, description, sha=HEAD):
        self.statuses[sha] = {"state": "success", "description": description}

    def check(self, main=BASE, head=HEAD):
        return self.wave["check_gate"]("example/repo", main, head, ["src/app/styles/example.css"])

    def test_direct_merge_pass_respects_the_required_tier_and_base(self):
        for description, tier, error in [
            (change_pass(BASE), "change", None),
            (change_pass(BASE), "full", "full PASS"),
            ("full PASS · evidence", "change", None),
            (change_pass(SOURCE), "change", "re-run the gate from the current base"),
        ]:
            with self.subTest(description=description, tier=tier):
                self.tier = tier
                self.status(description)
                if error:
                    with self.assertRaisesRegex(self.wave["Refusal"], error):
                        self.check()
                else:
                    self.assertEqual(self.check(), {HEAD: self.statuses[HEAD]})

    def test_forced_full_requires_complete_coverage(self):
        self.tier = "full"
        self.status("full PASS (performance lane skipped) · evidence")
        self.assertEqual(self.check(), self.statuses)
        with self.assertRaisesRegex(self.wave["Refusal"], "complete full PASS"):
            self.wave["check_gate"]("example/repo", BASE, HEAD, [], force_full=True)
        self.status("full PASS (complete) · evidence")
        self.assertEqual(self.wave["check_gate"]("example/repo", BASE, HEAD, [], force_full=True), self.statuses)

    def test_rebased_head_needs_a_pass_from_the_new_base(self):
        self.status(change_pass(BASE), sha=SOURCE)
        with self.assertRaisesRegex(self.wave["Refusal"], "not successful"):
            self.check(main=MOVED)
        self.status(change_pass(BASE))
        with self.assertRaisesRegex(self.wave["Refusal"], "re-run the gate from the current base"):
            self.check(main=MOVED)
        self.status(change_pass(MOVED))
        self.assertEqual(self.check(main=MOVED), {HEAD: self.statuses[HEAD]})

    def test_carried_change_pass_keeps_its_tier_and_source_base(self):
        self.status(change_pass(BASE), sha=SOURCE)
        self.status(f"carry-over {SOURCE[:12]} · {change_pass(BASE)}")
        self.assertEqual(self.check(), self.statuses)

        self.tier = "full"
        with self.assertRaisesRegex(self.wave["Refusal"], "full PASS"):
            self.check()
        self.tier = "change"
        with self.assertRaisesRegex(self.wave["Refusal"], "re-run the gate from the current base"):
            self.check(main=MOVED)
        self.status(f"carry-over {SOURCE[:12]} · {change_pass(MOVED)}")
        with self.assertRaisesRegex(self.wave["Refusal"], "matching direct change PASS"):
            self.check(main=MOVED)

    def test_merge_and_full_pass_refuse_runner_error_even_with_pass_description(self):
        self.statuses[HEAD] = {"state": "error", "description": "full PASS (complete) · stale"}
        with self.assertRaisesRegex(self.wave["Refusal"], "not successful"):
            self.check()
        with self.assertRaisesRegex(self.wave["Refusal"], "not successful"):
            self.wave["full_pass"](argparse.Namespace(sha=HEAD))

    def test_change_gate_summary_passes_lane_metrics_into_batch_records(self):
        lane = {"lane": "unit", "seconds": 18.75, "tests": 12, "files": 2, "budgetSeconds": 75,
                "recordedSeconds": None, "overBudget": 0.0, "growthWarning": False}
        with tempfile.TemporaryDirectory() as directory:
            evidence = Path(directory)
            (evidence / "gate-run.json").write_text(json.dumps({
                "head": HEAD, "tier": "change", "result": "PASS", "lanes": [lane | {"exitCode": 0}],
            }))
            summary = self.wave["gate_summary"](evidence, HEAD, 0)
            event_path = evidence / "event.json"
            event_path.write_text(json.dumps(summary))
            event = self.wave["batch_event"](event_path)
        self.assertEqual(summary["laneSeconds"], {"unit": 18.75})
        self.assertEqual(event.get("tier"), "change")
        self.assertEqual(event.get("lanes"), [lane])

    def test_complete_run_query(self):
        for description, source, expected in [
            ("full PASS (complete) · evidence", None, 0),
            ("full PASS · evidence", None, 1),
            ("full PASS (performance lane skipped) · evidence", None, 1),
            (change_pass(BASE), None, 1),
            ("none: records/docs only · evidence", None, 1),
            (None, None, 1),
            (f"carry-over {SOURCE[:12]} · full PASS (complete) · evidence", "full PASS (complete) · prior", 0),
            (f"carry-over {SOURCE[:12]} · full PASS (complete) · evidence", "full PASS · prior", 1),
        ]:
            with self.subTest(description=description):
                self.statuses.clear()
                if description:
                    self.status(description)
                if source:
                    self.status(source, sha=SOURCE)
                # Run the CLI in-process and stub only external I/O.
                with patch.object(sys, "argv", ["wave", "full-pass", HEAD]), patch.dict(self.wave, {
                    "git": lambda *args: {
                        ("rev-parse", "--show-toplevel"): ".",
                        ("config", "--local", "--get", "remote.origin.url"): "https://github.com/example/repo.git",
                        ("rev-parse", f"--disambiguate={SOURCE[:12]}"): SOURCE,
                    }[args],
                }), patch("sys.stderr", new=StringIO()):
                    self.assertEqual(self.wave["main"](), expected)


class WaveTest(unittest.TestCase):
    def setUp(self):
        self.new_fixture()

    def new_fixture(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        (self.root / "scripts").mkdir()
        (self.root / "bin").mkdir()
        self.env = dict(os.environ, HOME=str(self.root), PATH=f"{self.root}/bin:{os.environ['PATH']}")
        for name in ("GATE_EVIDENCE", "GATE_SHARD_WORKER"):
            self.env.pop(name, None)
        for name in ("WAVE_BATCH", "WAVE_STATE_FILE"):
            self.env.pop(name, None)
        self.env.update(WAVE_GATE_LOCK=str(self.root / "gate.lock"),
                        WAVE_SHIP_LOCK=str(self.root / "ship.lock"))
        self.install("bin/git", f"""
            case "$*" in
              'rev-parse --show-toplevel') pwd ;;
              'branch --show-current') echo "${{TEST_BRANCH:-task/384-wave}}" ;;
              'status --porcelain') ;;
              'rev-parse --git-dir') echo /checkout/git/worktrees/wave ;;
              'rev-parse --git-common-dir') echo /checkout/git ;;
              'remote get-url origin') echo https://github.com/example/repo.git ;;
              'rev-parse origin/main') echo "{BASE}" ;;
              'rev-parse HEAD') echo "{HEAD}" ;;
              'rev-parse --verify --end-of-options old-base^{{commit}}') echo "{BASE}" ;;
              'merge-base --is-ancestor '*) exit "${{TEST_ANCESTRY:-0}}" ;;
              'fetch origin'*) ;;
              '-c rerere.enabled=false -c rerere.autoupdate=false rebase --no-autostash --no-update-refs --rebase-merges origin/main')
                exit "${{TEST_CONFLICT:-0}}" ;;
              *) echo "unexpected git: $*" >&2; exit 99 ;;
            esac
        """)
        self.install("bin/gh", 'echo "unexpected gh: $*" >&2; exit 99')
        self.install("bin/flock", 'test "$1:$2" = "-w:7200" && exit "${TEST_LOCK:-0}"')
        self.install("scripts/gate.sh", f"""
            test "$*" = '--base {BASE} --full' || exit 99
            printf '%s\n' "$GATE_EVIDENCE" > "$HOME/gate-evidence-arg"
            mkdir -p "$GATE_EVIDENCE/lanes"
            printf '%s\n' '{{"head":"{HEAD}","sourceRevision":"{HEAD}","tier":"full","result":"FAIL"}}' > "$GATE_EVIDENCE/gate-run.json"
            printf '%s\n' '{{"sourceRevision":"{HEAD}","startedAt":"2026-11-18T10:00:00Z","generatedAt":"2026-11-18T10:00:06Z","commands":[{{"command":"pnpm test","status":"FAIL","steps":[{{"name":"unit-without-F19","lane":"unit","status":"FAIL","startedAt":"2026-11-18T10:00:01Z","finishedAt":"2026-11-18T10:00:04Z"}}]}}]}}' > "$GATE_EVIDENCE/verification-run.json"
            printf '%s\n' ' FAIL  tests/example.test.ts > rejects bad input' > "$GATE_EVIDENCE/lanes/unit.log"
            echo 'gate progress'
            exit 1
        """)

    def install(self, name, script):
        target = self.root / name
        target.write_text(f'#!/bin/sh\nprintf "%s %s\\n" "{name}" "$*" >> "$HOME/calls"\n' + script)
        target.chmod(0o755)

    def run_wave(self, *args, fake_clock=False, stderr_redirect=None, **env):
        python = [sys.executable, "-I"]
        if fake_clock:
            python += ["-c", """
import runpy, sys
from types import SimpleNamespace
now = 0
def sleep(seconds):
    global now
    now += seconds
    with open("merge-wait-seconds", "w") as f:
        f.write(str(now))
sys.argv = sys.argv[1:]
main = runpy.run_path(sys.argv[0])["main"]
main.__globals__["time"] = SimpleNamespace(monotonic=lambda: now, sleep=sleep)
sys.exit(main())
"""]
        command = [*python, str(HERE / "wave"), *args]
        if stderr_redirect:
            command = ["sh", "-c", stderr_redirect, "sh", *command]
        return subprocess.run(
            command, cwd=self.root,
            env=self.env | env, text=True, capture_output=True, timeout=15,
        )

    def make_batch(self, **options):
        self.batch_state = self.root / "batch.json"
        plan = self.root / "plan.json"
        plan.write_text(json.dumps({
            "batch": "trial",
            "base": BASE,
            "started_at": "2026-01-01T10:00:00Z",
            "order": [{"id": "A", "tickets": [12, 13], "status": "working", "est": "2–3 h",
                       "pr": None, "head": None, "gate_result": None}],
            **options,
        }))
        result = self.run_wave("state", "init", "--plan", str(plan), "--state-file", str(self.batch_state))
        self.assertEqual(result.returncode, 0, result.stderr)

    def ingest_event(self, event, stdin=True):
        source = "-"
        if not stdin:
            path = self.root / "event.json"
            path.write_text(json.dumps(event))
            source = str(path)
        result = subprocess.run(
            [sys.executable, "-I", str(HERE / "wave"), "ingest", source,
             "--state-file", str(self.batch_state)],
            input=json.dumps(event) if stdin else None, cwd=self.root, env=self.env,
            text=True, capture_output=True, timeout=15,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        return result, json.loads(self.batch_state.read_text())

    def test_batch_child_completed_queues_exact_head_for_gate(self):
        self.make_batch(log=["Earlier decision"])
        result, state = self.ingest_event({
            "type": "child-completed", "bundle": "A", "child": "child-1", "pr": 20, "head": HEAD,
        }, stdin=False)
        self.assertEqual(result.stdout, "Recorded child-completed for #12, #13.\n")
        bundle = state["order"][0]
        self.assertEqual((bundle["status"], bundle["pr"], bundle["head"]), ("draft-pr", 20, HEAD))
        self.assertEqual(bundle["next_action"], "Queue gate at this bundle's turn")
        self.assertEqual(state["children"]["child-1"]["status"], "completed")
        self.assertEqual(state["log"][0], "Earlier decision")
        self.assertEqual(state["log"][1]["type"], "child-completed")

    def test_batch_child_failed_requests_a_decision_without_echoing_logs(self):
        self.make_batch()
        secret_log = "RAW-LOG-EXAMPLE" * 100000
        result, state = self.ingest_event({
            "type": "child-failed", "ticket": 12, "child": "child-1", "log": secret_log,
            "stderr": secret_log, "message": secret_log,
        })
        self.assertEqual(result.stdout, "Decide whether to retry the child for #12, #13.\n")
        self.assertLessEqual(len(result.stdout + result.stderr), 1000)
        self.assertNotIn("RAW-LOG-EXAMPLE", result.stdout + result.stderr + self.batch_state.read_text())
        self.assertEqual(state["order"][0]["status"], "child-failed")
        self.assertEqual(state["children"]["child-1"]["status"], "failed")

    def test_batch_reviewer_completion_asks_for_verdict(self):
        self.make_batch(order=[{"id": "A", "tickets": [12, 13], "status": "review", "pr": 20, "head": HEAD}])
        result, state = self.ingest_event({"type": "child-completed", "bundle": "A", "child": "review-1",
                                           "role": "reviewer"})
        self.assertEqual(result.stdout, "Confirm review findings and verdict for #12, #13.\n")
        self.assertEqual(state["order"][0]["status"], "review")

    def test_batch_new_pr_clears_the_previous_head_and_gate(self):
        self.make_batch(order=[{"id": "A", "tickets": [12], "pr": 20, "head": HEAD,
                                "status": "ready", "gate_result": "PASS"}])
        result, state = self.ingest_event({"type": "child-completed", "bundle": "A", "child": "child-1", "pr": 21})
        self.assertEqual(result.stdout, "Confirm draft PR and exact head for #12.\n")
        bundle = state["order"][0]
        self.assertEqual(bundle["status"], "working")
        self.assertEqual((bundle["pr"], bundle["head"], bundle["gate_result"]), (21, None, None))

    def test_batch_gate_pass_ingests_gate_summary_and_queues_review(self):
        self.make_batch()
        self.ingest_event({"type": "child-completed", "bundle": "A", "child": "child-1",
                           "pr": 20, "head": HEAD})
        result, state = self.ingest_event({
            "head": HEAD, "gatedHead": SOURCE, "result": "PASS", "verifySeconds": 25, "statusPosted": True,
        }, stdin=False)
        self.assertEqual(result.stdout, "Recorded gate-pass for #12, #13.\n")
        bundle = state["order"][0]
        self.assertEqual(bundle["status"], "review")
        self.assertEqual(bundle["next_action"], "Request review of the gated head")
        self.assertEqual(bundle["gate_result"], {"head": HEAD, "gatedHead": SOURCE, "result": "PASS",
                                                "verifySeconds": 25, "statusPosted": True})

    def test_batch_gate_fail_requests_retry_or_fix(self):
        self.make_batch(order=[{"id": "A", "tickets": [12], "head": HEAD, "status": "gate"}])
        result, state = self.ingest_event({"type": "gate-fail", "event_id": "gate-a", "bundle": "A",
                                           "head": HEAD, "tier": "full"})
        self.assertEqual(result.stdout, "Decide whether to retry the gate or fix the failure for #12.\n")
        self.assertEqual(state["order"][0]["gate_result"], {"head": HEAD, "tier": "full", "result": "FAIL"})
        self.assertEqual(state["order"][0]["status"], "gate-failed")

    def test_batch_gate_preflight_refusal_has_no_tested_head(self):
        self.make_batch(order=[{"id": "A", "tickets": [12], "status": "gate"}])
        result, state = self.ingest_event({"result": "REFUSED", "event_id": "gate-a", "bundle": "A",
                                           "error": "RAW-LOG-EXAMPLE"})
        self.assertIn("retry the gate", result.stdout)
        self.assertEqual(state["order"][0]["gate_result"], {"result": "REFUSED"})
        self.assertNotIn("RAW-LOG-EXAMPLE", self.batch_state.read_text())

    def test_batch_other_head_gate_receipt_leaves_the_current_gate_pending(self):
        self.make_batch(order=[{"id": "A", "tickets": [12], "head": HEAD, "status": "gate",
                                "updated_at": "2026-01-01T11:00:00Z"}])
        before = json.loads(self.batch_state.read_text())
        result, state = self.ingest_event({"type": "gate-pass", "bundle": "A", "head": SOURCE,
                                           "at": "2026-01-01T11:30:00Z"})
        self.assertIn("pending its matching head", result.stdout)
        self.assertEqual(state["log"][-1]["head"], SOURCE)
        row = state["order"][0]
        self.assertEqual(row["results"]["gate"][SOURCE]["type"], "gate-pass")
        self.assertEqual(row["status"], before["order"][0]["status"])
        self.assertNotIn("gate_result", row)

    def test_batch_unpublished_pass_does_not_queue_review(self):
        self.make_batch(order=[{"id": "A", "tickets": [12], "head": HEAD, "status": "gate"}])
        result, state = self.ingest_event({"head": HEAD, "result": "PASS", "statusPosted": False})
        self.assertEqual(result.stdout, "Verify publication of the gate status for #12.\n")
        self.assertEqual(state["order"][0]["status"], "gate")

    def test_batch_gate_and_reviewer_results_cannot_skip_or_reopen_stages(self):
        self.make_batch(order=[{"id": "A", "tickets": [12], "status": "todo", "pr": 20, "head": HEAD}])
        gate_pass = {"type": "gate-pass", "bundle": "A", "pr": 20, "head": HEAD}
        reviewer = {"type": "child-completed", "bundle": "A", "role": "reviewer",
                    "child": "review-a", "pr": 20, "head": HEAD}
        for event, reason in ((gate_pass, "pending the matching draft"),
                              (reviewer, "pending the matching review")):
            with self.subTest(reason=reason):
                result, state = self.ingest_event(event)
                self.assertIn(reason, result.stdout)
                self.assertEqual(state["order"][0]["status"], "todo")

        result, review = self.ingest_event({"type": "child-completed", "bundle": "A", "child": "worker-a",
                                            "pr": 20, "head": HEAD})
        self.assertIn("Confirm review findings and verdict", result.stdout)
        result, state = self.ingest_event(gate_pass | {"pr": 21})
        self.assertIn("with a superseded PR", result.stdout)
        self.assertEqual(state, review | {"log": state["log"]})

        state["order"][0]["status"] = "ready"
        self.batch_state.write_text(json.dumps(state))
        for event, reason in (
            (gate_pass | {"event_id": "late-gate"}, "Recorded gate-pass"),
            (reviewer | {"event_id": "late-review"}, "pending the matching review"),
            ({"type": "stall", "bundle": "A", "child": "worker-a"}, "after the bundle is ready"),
        ):
            with self.subTest(reason=reason):
                result, state = self.ingest_event(event)
                self.assertIn(reason, result.stdout)
                self.assertEqual(state["order"][0]["status"], "ready")


    def test_batch_same_head_worker_completion_preserves_the_gate_failure(self):
        self.make_batch(order=[{"id": "A", "tickets": [12], "status": "gate", "pr": 20, "head": HEAD}])
        _, failed = self.ingest_event({"type": "gate-fail", "bundle": "A", "head": HEAD, "event_id": "gate-a"})
        result, state = self.ingest_event({"type": "child-completed", "bundle": "A", "child": "worker-a",
                                           "pr": 20, "head": HEAD})
        self.assertEqual(result.stdout, "Recorded current-draft worker completion for #12.\n")
        for field in ("status", "gate_result", "next_action"):
            self.assertEqual(state["order"][0][field], failed["order"][0][field])

    def test_batch_late_gate_pass_survives_a_newer_same_head_worker_receipt(self):
        self.make_batch(order=[{"id": "A", "tickets": [12], "status": "gate", "pr": 20, "head": HEAD,
                                "updated_at": "2026-01-01T10:01:00Z"}])
        _, receipt = self.ingest_event({"type": "child-completed", "bundle": "A", "child": "worker-a",
                                        "pr": 20, "head": HEAD, "at": "2026-01-01T10:03:00Z"})
        self.assertEqual(receipt["order"][0]["status"], "gate")
        self.assertEqual(receipt["order"][0]["updated_at"], "2026-01-01T10:01:00Z")
        self.assertEqual(receipt["children"]["worker-a"]["at"], "2026-01-01T10:03:00Z")

        passed = {"type": "gate-pass", "bundle": "A", "pr": 20, "head": HEAD, "at": "2026-01-01T10:02:00Z"}
        result, state = self.ingest_event(passed)
        self.assertEqual(result.stdout, "Recorded gate-pass for #12.\n")
        self.assertEqual(state["order"][0]["status"], "review")
        self.assertEqual(state["order"][0]["updated_at"], "2026-01-01T10:02:00Z")
        _, replayed = self.ingest_event(passed)
        self.assertEqual(replayed, state)

    def ingest_local_event(self, event):
        if not hasattr(self, "wave_main"):
            self.wave_main = runpy.run_path(str(HERE / "wave"))["main"]
        event_path = self.root / "event.json"
        event_path.write_text(json.dumps(event))
        output = StringIO()
        with patch.object(sys, "argv", ["wave", "ingest", str(event_path),
                                        "--state-file", str(self.batch_state)]), redirect_stdout(output):
            self.assertEqual(self.wave_main(), 0)
        return output.getvalue(), json.loads(self.batch_state.read_text())

    def test_batch_older_gate_pass_cannot_replace_the_newer_failure(self):
        self.make_batch(order=[{"id": "A", "tickets": [12], "status": "gate", "pr": 20, "head": HEAD}])
        target = {"bundle": "A", "pr": 20, "head": HEAD}
        _, failed = self.ingest_local_event(target | {"type": "gate-fail", "at": "2026-01-01T10:05:00Z"})
        result, state = self.ingest_local_event(target | {"type": "gate-pass", "at": "2026-01-01T10:03:00Z"})
        self.assertIn("older than the recorded gate result", result)
        self.assertEqual(state, failed | {"log": state["log"]})
        result, replayed = self.ingest_local_event(target | {"type": "gate-pass", "at": "2026-01-01T10:03:00Z"})
        self.assertIn("older than the recorded gate result", result)
        self.assertEqual(replayed, state)
        _, passed = self.ingest_local_event(target | {"type": "gate-pass", "at": "2026-01-01T10:06:00Z"})
        result, state = self.ingest_local_event(target | {"type": "gate-fail", "at": "2026-01-01T10:04:00Z"})
        self.assertIn("older than the recorded gate result", result)
        self.assertEqual(state["order"][0]["status"], "review")
        self.assertEqual(state, passed | {"log": state["log"]})

    def test_batch_newest_reviewer_result_wins_without_closing_review(self):
        self.make_batch(order=[{"id": "A", "tickets": [12], "status": "review", "pr": 20, "head": HEAD}])
        reviewer = {"bundle": "A", "pr": 20, "head": HEAD, "role": "reviewer", "child": "review-a"}
        _, failed = self.ingest_local_event(reviewer | {"type": "child-failed", "at": "2026-01-01T10:04:00Z"})
        self.assertEqual(failed["order"][0]["status"], "review")
        result, state = self.ingest_local_event(reviewer | {"type": "child-completed", "at": "2026-01-01T10:03:00Z"})
        self.assertIn("older than the recorded review result", result)
        self.assertEqual(state, failed | {"log": state["log"]})
        result, state = self.ingest_local_event(reviewer | {"type": "child-completed", "at": "2026-01-01T10:05:00Z"})
        self.assertIn("Confirm review findings and verdict", result)
        self.assertEqual(state["order"][0]["status"], "review")

    def test_batch_retains_early_gate_and_review_results_until_the_worker_reports_the_head(self):
        self.make_batch()
        target = {"bundle": "A", "pr": 20, "head": HEAD}
        early_review = target | {"type": "child-completed", "role": "reviewer", "child": "review-a",
                                 "at": "2026-01-01T10:04:00Z"}
        early_gate = target | {"type": "gate-pass", "event_id": "run-1", "at": "2026-01-01T10:03:00Z"}
        for event in (early_review, early_gate):
            result, pending = self.ingest_local_event(event)
            self.assertIn("pending", result)
            self.assertEqual(pending["order"][0]["status"], "working")
        result, state = self.ingest_local_event(target | {"type": "child-completed", "child": "worker-a",
                                                    "at": "2026-01-01T10:02:00Z"})
        self.assertIn("Confirm review findings and verdict", result)
        row = state["order"][0]
        self.assertEqual((row["status"], row["head"], row["gate_result"]["result"]), ("review", HEAD, "PASS"))
        result, replayed = self.ingest_local_event(early_gate)
        self.assertEqual(result, "none\n")
        self.assertEqual(replayed, state)

    def test_batch_stall_does_not_mask_late_worker_failure_or_fixer_completion(self):
        for stage, event, expected in (
            ("working", {"type": "child-failed"}, "child-failed"),
            ("gate-failed", {"type": "child-completed", "pr": 20, "head": SOURCE}, "draft-pr"),
        ):
            with self.subTest(stage=stage):
                self.make_batch(order=[{"id": "A", "tickets": [12], "status": stage, "pr": 20, "head": HEAD}])
                target = {"bundle": "A", "child": "worker-a"}
                self.ingest_local_event(target | {"type": "stall", "at": "2026-01-01T10:05:00Z"})
                _, state = self.ingest_local_event(target | event | {"at": "2026-01-01T10:03:00Z"})
                self.assertEqual(state["order"][0]["status"], expected)
                self.assertNotIn("stalled_from", state["order"][0])
                self.batch_state.unlink()

    def test_batch_reviewer_stall_survives_unrelated_receipts_until_that_child_returns(self):
        self.make_batch(order=[{"id": "A", "tickets": [12], "status": "review", "pr": 20, "head": HEAD}])
        target = {"bundle": "A", "pr": 20, "head": HEAD}
        reviewer = target | {"role": "reviewer", "child": "reviewer-a"}
        self.ingest_local_event(reviewer | {"type": "stall", "at": "2026-01-01T10:05:00Z"})
        for receipt in (
            target | {"child": "worker-a", "at": "2026-01-01T10:03:00Z"},
            reviewer | {"child": "reviewer-b", "at": "2026-01-01T10:04:00Z"},
        ):
            result, state = self.ingest_local_event(receipt | {"type": "child-completed"})
            self.assertEqual(result, "Inspect the stalled work for #12.\n")
            self.assertEqual(state["order"][0]["status"], "stalled")
            self.assertEqual(state["order"][0]["next_action"], "Inspect the stalled work")
            self.assertEqual(state["next"], "Inspect the stalled work")
            self.assertEqual(state["children"]["reviewer-a"]["status"], "stalled")

        result, state = self.ingest_local_event(reviewer | {
            "type": "child-completed", "at": "2026-01-01T10:03:30Z",
        })
        self.assertEqual(result, "Confirm review findings and verdict for #12.\n")
        self.assertEqual(state["order"][0]["status"], "review")
        self.assertEqual(state["children"]["reviewer-a"]["status"], "completed")
        self.assertEqual(state["order"][0]["results"]["review"][HEAD]["child"], "reviewer-b")

    def test_batch_early_worker_failure_applies_when_its_draft_is_selected(self):
        target = {"bundle": "A", "pr": 20, "head": HEAD, "child": "fixer"}
        completed = target | {"type": "child-completed", "at": "2026-01-01T10:03:00Z"}
        failed = target | {"type": "child-failed", "at": "2026-01-01T10:04:00Z"}
        self.make_batch()
        initial = self.batch_state.read_bytes()
        for delivery in ((failed, completed), (completed, failed)):
            with self.subTest(order=[event["type"] for event in delivery]):
                self.batch_state.write_bytes(initial)
                _, pending = self.ingest_local_event(delivery[0])
                self.assertIn(HEAD, pending["order"][0]["results"]["worker"])
                result, state = self.ingest_local_event(delivery[1])
                row = state["order"][0]
                self.assertEqual((row["pr"], row["head"], row["status"]), (20, HEAD, "child-failed"))
                self.assertEqual(row["results"]["worker"][HEAD]["result"], "failed")
                self.assertEqual(state["children"]["fixer"]["status"], "failed")
                self.assertEqual(result, "Decide whether to retry the child for #12, #13.\n")

    def test_batch_worker_receipt_cannot_prevent_a_newer_draft_from_becoming_current(self):
        self.make_batch()
        worker = {"type": "child-completed", "bundle": "A", "pr": 20, "child": "worker-a"}
        self.ingest_local_event(worker | {"head": HEAD, "at": "2026-01-01T10:01:00Z"})
        self.ingest_local_event(worker | {"head": HEAD, "at": "2026-01-01T10:05:00Z"})
        _, state = self.ingest_local_event(worker | {"head": SOURCE, "at": "2026-01-01T10:03:00Z"})
        self.assertEqual(state["order"][0]["head"], SOURCE)
        result, state = self.ingest_local_event(worker | {"head": BASE, "at": "2026-01-01T10:02:00Z"})
        self.assertIn("earlier draft", result)
        self.assertEqual(state["order"][0]["head"], SOURCE)
        self.assertEqual(state["order"][0]["results"]["worker"][HEAD]["at"], "2026-01-01T10:05:00Z")

    def test_batch_worker_gate_results_converge_across_delivery_orders_and_stalls(self):
        self.batch_state = self.root / "batch.json"
        initial = {"batch": "permutations", "order": [{"id": "A", "tickets": [12], "status": "working"}]}
        target = {"bundle": "A", "pr": 20, "head": HEAD}
        events = (
            target | {"type": "child-completed", "child": "worker-a", "at": "2026-01-01T10:01:00Z"},
            target | {"type": "gate-pass", "at": "2026-01-01T10:03:00Z"},
            target | {"type": "gate-fail", "at": "2026-01-01T10:05:00Z"},
        )
        stall = {"type": "stall", "bundle": "A", "at": "2026-01-01T10:02:00Z"}
        for order in permutations(events):
            for position in (None, *range(len(events) + 1)):
                with self.subTest(order=[event["type"] for event in order], stall=position):
                    self.batch_state.write_text(json.dumps(initial))
                    delivery = order if position is None else (*order[:position], stall, *order[position:])
                    for event in delivery:
                        _, state = self.ingest_local_event(event)
                    row = state["order"][0]
                    self.assertEqual((row["status"], row["gate_result"]["result"]), ("gate-failed", "FAIL"))
                    self.assertEqual(row["results"]["gate"][HEAD]["at"], "2026-01-01T10:05:00Z")
                    self.assertNotIn("stalled_from", row)

    def test_batch_stalls_resume_the_interrupted_worker_gate_or_review_stage(self):
        self.make_batch(order=[{"id": "A", "tickets": [12], "status": "working", "pr": 20, "head": HEAD}])
        target = {"bundle": "A", "pr": 20, "head": HEAD}
        worker_stall = target | {"type": "stall", "child": "worker-a"}
        self.ingest_event(worker_stall | {"at": "2026-01-01T10:10:00Z"})
        _, stalled = self.ingest_event(worker_stall | {"at": "2026-01-01T10:11:00Z"})
        result, after = self.ingest_event(target | {"type": "gate-pass", "at": "2026-01-01T10:12:00Z"})
        self.assertIn("pending the matching draft", result.stdout)
        self.assertEqual(stalled["order"][0]["stalled_from"], "working")
        self.assertEqual(after["order"][0]["status"], "stalled")

        target = target | {"head": SOURCE}
        _, draft = self.ingest_event(target | {
            "type": "child-completed", "child": "worker-a", "at": "2026-01-01T10:10:30Z",
        })
        self.assertEqual(draft["order"][0]["status"], "draft-pr")
        self.assertEqual(draft["order"][0]["updated_at"], "2026-01-01T10:11:00Z")
        self.assertNotIn("stalled_from", draft["order"][0])
        _, waiting = self.ingest_event(target | {"type": "stall", "at": "2026-01-01T10:15:00Z"})
        self.assertEqual(waiting["order"][0]["stalled_from"], "draft-pr")
        _, receipt = self.ingest_event(target | {
            "type": "child-completed", "child": "worker-a", "at": "2026-01-01T10:16:30Z",
        })
        self.assertEqual(receipt["order"][0]["status"], waiting["order"][0]["stalled_from"])
        self.assertEqual(receipt["order"][0]["updated_at"], waiting["order"][0]["updated_at"])

        _, review = self.ingest_event(target | {"type": "gate-pass", "at": "2026-01-01T10:14:00Z"})
        self.assertEqual(review["order"][0]["status"], "review")
        self.assertEqual(review["order"][0]["updated_at"], "2026-01-01T10:15:00Z")
        self.assertNotIn("stalled_from", review["order"][0])

        reviewer = target | {"child": "reviewer-a", "role": "reviewer"}
        _, waiting = self.ingest_event(reviewer | {"type": "stall", "at": "2026-01-01T10:17:00Z"})
        self.assertEqual(waiting["order"][0]["stalled_from"], "review")
        result, review = self.ingest_event(reviewer | {"type": "child-completed", "at": "2026-01-01T10:16:00Z"})
        self.assertEqual(result.stdout, "Confirm review findings and verdict for #12.\n")
        self.assertEqual(review["order"][0]["status"], "review")
        self.assertNotIn("stalled_from", review["order"][0])
        result, state = self.ingest_event(target | {
            "type": "stall", "child": "reviewer-a", "at": "2026-01-01T10:18:00Z",
        })
        self.assertIn("after the reviewer finished", result.stdout)
        self.assertEqual(state, review | {"log": state["log"]})

    def test_batch_gate_and_review_fixes_require_fresh_results_for_each_new_head(self):
        self.make_batch(order=[{"id": "A", "tickets": [12], "status": "gate", "pr": 20, "head": BASE}])
        target = {"bundle": "A", "pr": 20}
        _, failed = self.ingest_event(target | {"type": "gate-fail", "head": BASE, "event_id": "gate-a"})
        self.assertEqual(failed["order"][0]["status"], "gate-failed")
        worker = target | {"type": "child-completed", "child": "worker-a"}
        _, draft = self.ingest_event(worker | {"head": SOURCE})
        self.assertEqual(draft["order"][0]["status"], "draft-pr")
        self.assertIsNone(draft["order"][0]["gate_result"])
        _, review = self.ingest_event(target | {"type": "gate-pass", "head": SOURCE})
        self.assertEqual(review["order"][0]["status"], "review")

        reviewer = target | {"type": "child-completed", "role": "reviewer"}
        result, _ = self.ingest_event(reviewer | {"child": "reviewer-a", "head": SOURCE})
        self.assertIn("Confirm review findings and verdict", result.stdout)
        _, draft = self.ingest_event(worker | {"head": HEAD})
        self.assertEqual(draft["order"][0]["status"], "draft-pr")
        self.assertIsNone(draft["order"][0]["gate_result"])
        result, _ = self.ingest_event(reviewer | {"child": "reviewer-a", "head": SOURCE,
                                                "event_id": "late-first-review"})
        self.assertIn("pending its matching head", result.stdout)
        _, review = self.ingest_event(target | {"type": "gate-pass", "head": HEAD})
        self.assertEqual(review["order"][0]["status"], "review")
        result, state = self.ingest_event(reviewer | {"child": "reviewer-b", "head": HEAD})
        self.assertIn("Confirm review findings and verdict", result.stdout)
        self.assertEqual(state["order"][0]["status"], "review")

    def test_batch_watchdog_stall_preserves_other_bundles(self):
        self.make_batch(order=[{"id": "A", "tickets": [12], "status": "working"},
                               {"id": "B", "tickets": [13], "status": "draft-pr"}])
        result, state = self.ingest_event({"type": "stall", "bundle": "A", "child": "child-1"})
        self.assertEqual(result.stdout, "Inspect the stalled work for #12.\n")
        self.assertEqual([row["status"] for row in state["order"]], ["stalled", "draft-pr"])
        self.assertEqual(state["children"]["child-1"]["status"], "stalled")

    def test_batch_handoff_renders_current_status_and_next_action(self):
        self.make_batch()
        self.ingest_event({"type": "child-completed", "bundle": "A", "child": "child-1",
                           "pr": 20, "head": HEAD})
        result = self.run_wave("state", "handoff", "--state-file", str(self.batch_state))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("## Current batch\n\nBatch `trial`\n", result.stdout)
        self.assertIn(f"| #12, #13 | Draft PR | #20 | {HEAD[:12]} | — | Queue gate at this bundle's turn |",
                      result.stdout)

    def test_batch_handoff_sanitizes_the_stored_name(self):
        state_file = self.root / "state.json"
        source = json.dumps({"batch": "Night shift / Week 4\n`draft`"})
        state_file.write_text(source)
        result = self.run_wave("state", "handoff", WAVE_STATE_FILE=str(state_file))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Batch `Night shift Week 4 draft`\n", result.stdout)
        self.assertEqual(state_file.read_text(), source)

    def mock_batch_github(self, **options):
        command = self.root / "bin/gh"
        command.write_text(f"#!{sys.executable}\n" + """
import json
from pathlib import Path
import sys

args = sys.argv[1:]
path = Path.home() / "github.json"
db = json.loads(path.read_text()) if path.exists() else {"items": {}, "comments": []}
with (Path.home() / "github-calls").open("a") as log:
    log.write(json.dumps(args) + "\\n")
def arg(flag):
    return args[args.index(flag) + 1]
response = None
if args[:2] == ["project", "view"]:
    if (Path.home() / "project-unavailable").exists():
        print("PRIVATE GH DIAGNOSTIC", file=sys.stderr)
        sys.exit(1)
    response = {"id": "project-7"}
elif args[:2] == ["project", "field-list"]:
    response = {"fields": [{"name": "Wave " + name, "id": name, "type": "ProjectV2Field"}
                           for name in ("Status", "PR", "Head", "Gate", "Estimate", "Actual", "ETA")]}
elif args[:2] == ["project", "item-add"]:
    ticket = arg("--url").rsplit("/", 1)[1]
    db["items"].setdefault(ticket, {})
    response = {"id": ticket}
elif args[:2] == ["project", "item-edit"]:
    assert arg("--project-id") == "project-7"
    field = arg("--field-id")
    db["items"][arg("--id")][field] = arg("--text")
    lost_reply = Path.home() / "lose-field-reply"
    if lost_reply.exists() and lost_reply.read_text() == field:
        path.write_text(json.dumps(db))
        sys.exit(1)
elif args[0] == "api" and "--paginate" in args:
    assert "--slurp" in args and "repos/example/repo/issues/99/comments?per_page=100" in args
    response = [[{"body": body} for body in db["comments"]]]
elif args[0] == "api" and arg("--method") == "POST":
    assert "repos/example/repo/issues/99/comments" in args
    body = arg("-f").removeprefix("body=")
    db["comments"].append(body)
    response = {"body": body}
    if (Path.home() / "lose-summary-reply").exists():
        path.write_text(json.dumps(db))
        sys.exit(1)
else:
    sys.exit(99)
path.write_text(json.dumps(db))
if response is not None:
    print(json.dumps(response))
""")
        command.chmod(0o755)
        self.make_batch(**{
            "github": {"repo": "example/repo", "project": 7, "summary_issue": 99},
            "hosts": {"other": "TEST_HOST_VALUE"},
            "deploys": [{"window": 1, "status": "todo", "bundles": ["A"]}],
            **options,
        })
        return self.root / "github.json"

    def test_batch_board_updates_each_ticket_and_skips_routine_comments(self):
        board = self.mock_batch_github()
        event = {"type": "child-completed", "bundle": "A", "child": "child-1", "pr": 20, "head": HEAD,
                 "at": "2026-01-01T11:00:00Z", "log": "PRIVATE_PATH_EXAMPLE"}
        self.ingest_event(event)
        expected = {"Status": "Draft PR", "PR": "#20", "Head": HEAD, "Gate": "—", "Estimate": "2–3 h",
                    "Actual": "1 h", "ETA": "2026-01-01T12:00Z–2026-01-01T13:00Z"}
        self.assertEqual(json.loads(board.read_text()), {"items": {"12": expected, "13": expected},
                                                         "comments": []})
        calls = self.root / "github-calls"
        first_run = calls.read_text()
        self.assertNotIn("PRIVATE_PATH_EXAMPLE", first_run)
        self.assertNotIn("TEST_HOST_VALUE", first_run)
        self.ingest_event(event | {"log": "different log content"})
        self.assertEqual(calls.read_text(), first_run)

    def test_batch_state_ready_records_the_transition_and_updates_the_board(self):
        board = self.mock_batch_github(
            order=[{"id": "A", "tickets": [12, 13], "status": "gate", "pr": 20, "head": HEAD}],
        )
        _, review = self.ingest_event({"type": "gate-pass", "bundle": "A", "head": HEAD})
        result = self.run_wave("state", "ready", "A", "--head", HEAD, "--state-file", str(self.batch_state))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertLessEqual(len(result.stdout), 1000)
        self.assertIn("merge", result.stdout.lower())
        state = json.loads(self.batch_state.read_text())
        row = state["order"][0]
        self.assertEqual(row["status"], "ready")
        self.assertEqual(row["gate_result"], review["order"][0]["gate_result"])
        self.assertEqual(state["next"], row["next_action"])
        self.assertIn("merge", row["next_action"].lower())
        self.assertEqual(row["updated_at"], state["updated_at"])
        self.assertEqual([(entry["type"], entry["head"]) for entry in state["log"]],
                         [("gate-pass", HEAD), ("ready", HEAD)])
        self.assertEqual(state["log"][-1]["decision"] + "\n", result.stdout)
        db = json.loads(board.read_text())
        self.assertEqual([db["items"][ticket]["Status"] for ticket in ("12", "13")], ["Ready", "Ready"])
        self.assertEqual(db["comments"], [])

    def test_batch_state_ready_refusals_leave_state_and_board_unchanged(self):
        passing = {"head": HEAD, "result": "PASS"}
        row = {"id": "A", "tickets": [12], "status": "review", "pr": 20, "head": HEAD,
               "gate_result": passing}
        self.mock_batch_github(order=[row])
        state = json.loads(self.batch_state.read_text())
        for changes, head, reason in (
            ({"status": "gate"}, HEAD, "bundle must be in review"),
            ({"status": "stalled", "stalled_from": "review"}, HEAD, "bundle must be in review"),
            ({}, SOURCE, "head does not match"),
            ({}, HEAD[:12], "head must be a full"),
            ({"gate_result": None}, HEAD, "no passing gate result"),
            ({"gate_result": {"head": HEAD, "result": "FAIL"}}, HEAD, "no passing gate result"),
            ({"gate_result": passing | {"head": SOURCE}}, HEAD, "no passing gate result"),
            ({"gate_result": "PASS"}, HEAD, "no passing gate result"),
        ):
            with self.subTest(changes=changes, head=head):
                self.batch_state.write_text(json.dumps(state | {"order": [row | changes]}))
                before = self.batch_state.read_bytes()
                result = self.run_wave("state", "ready", "A", "--head", head,
                                       WAVE_STATE_FILE=str(self.batch_state))
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, "")
                self.assertEqual(len(result.stderr.splitlines()), 1)
                self.assertIn(reason, result.stderr)
                self.assertEqual(self.batch_state.read_bytes(), before)
                self.assertFalse((self.root / "github-calls").exists())

    def test_batch_state_ready_replay_retries_board_sync_then_leaves_state_unchanged(self):
        board = self.mock_batch_github(order=[{"id": "A", "tickets": [12], "status": "review", "pr": 20,
                                              "head": HEAD, "gate_result": {"head": HEAD, "result": "PASS"}}])
        selected = self.root / "scopesigma-batch" / "trial" / "state.json"
        selected.parent.mkdir(parents=True)
        self.batch_state = self.batch_state.rename(selected)
        unavailable = self.root / "project-unavailable"
        unavailable.touch()
        commands = ("state", "ready", "A", "--head", HEAD)
        first = self.run_wave(*commands, "--batch", "trial", WAVE_BATCH="different-batch")
        self.assertEqual(first.returncode, 0, first.stderr)
        state = json.loads(self.batch_state.read_text())
        self.assertEqual(state["order"][0]["status"], "ready")
        self.assertEqual([error["target"] for error in state["github_errors"]], ["board"])
        unavailable.unlink()
        retry = self.run_wave(*commands, WAVE_BATCH="trial")
        self.assertEqual(retry.returncode, 0, retry.stderr)
        self.assertEqual(retry.stdout, first.stdout)
        self.assertEqual(json.loads(board.read_text())["items"]["12"]["Status"], "Ready")
        before = self.batch_state.read_bytes()
        saved = json.loads(before)
        self.assertEqual(saved["log"], state["log"])
        self.assertEqual(saved["updated_at"], state["updated_at"])
        calls = (self.root / "github-calls").read_text()
        repeat = self.run_wave(*commands, "--state-file", str(self.batch_state))
        self.assertEqual(repeat.returncode, 0, repeat.stderr)
        self.assertEqual(repeat.stdout, first.stdout)
        self.assertEqual(self.batch_state.read_bytes(), before)
        self.assertEqual((self.root / "github-calls").read_text(), calls)

    def test_batch_state_ready_rechecks_the_stage_after_merge(self):
        self.make_batch(order=[{"id": "A", "tickets": [12], "status": "review", "pr": 20, "head": HEAD,
                                "gate_result": {"head": HEAD, "result": "PASS"}}])
        commands = ("state", "ready", "A", "--head", HEAD, "--state-file", str(self.batch_state))
        result = self.run_wave(*commands)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.ingest_event({"type": "merged", "bundle": "A", "head": HEAD})
        merged = self.batch_state.read_bytes()
        result = self.run_wave(*commands)
        self.assertEqual(result.returncode, 1)
        self.assertIn("bundle must be in review", result.stderr)
        self.assertEqual(self.batch_state.read_bytes(), merged)

    def test_batch_clock_starts_when_each_bundle_leaves_todo_without_rewriting_other_tickets(self):
        board = self.mock_batch_github(order=[
            {"id": "A", "tickets": [12], "status": "todo", "est": "2 h"},
            {"id": "B", "tickets": [13], "status": "todo", "est": "2–3 h"},
        ])
        _, state = self.ingest_event({"type": "child-completed", "bundle": "A", "child": "worker-a",
                                      "pr": 20, "head": SOURCE, "at": "2026-01-01T10:30:00Z"})
        self.assertEqual(state["order"][0]["started_at"], "2026-01-01T10:30:00Z")
        self.assertNotIn("started_at", state["order"][1])
        first_item = json.loads(board.read_text())["items"]["12"]
        calls = self.root / "github-calls"
        first_call_count = len(calls.read_text().splitlines())

        _, state = self.ingest_event({"type": "child-completed", "bundle": "B", "child": "worker-b",
                                      "pr": 21, "head": HEAD, "at": "2026-01-01T12:00:00Z"})
        self.assertEqual(state["order"][1]["started_at"], "2026-01-01T12:00:00Z")
        writes = [json.loads(line) for line in calls.read_text().splitlines()[first_call_count:]]
        edits = [(args[args.index("--id") + 1], args[args.index("--field-id") + 1])
                 for args in writes if args[1] == "item-edit"]
        self.assertCountEqual(edits, [("13", field) for field in ("Status", "PR", "Head", "Actual", "ETA")])
        self.assertEqual([args[args.index("--url") + 1].rsplit("/", 1)[1]
                          for args in writes if args[1] == "item-add"], ["13"])
        self.assertEqual(json.loads(board.read_text())["items"]["12"], first_item)

        _, state = self.ingest_event({"type": "gate-pass", "bundle": "B", "head": HEAD,
                                      "at": "2026-01-01T12:30:00Z"})
        self.assertEqual(state["order"][1]["started_at"], "2026-01-01T12:00:00Z")
        item = json.loads(board.read_text())["items"]["13"]
        self.assertEqual((item["Actual"], item["ETA"]), ("0.5 h", "2026-01-01T14:00Z–2026-01-01T15:00Z"))

    def test_batch_milestones_create_one_summary_each(self):
        board = self.mock_batch_github(
            order=[{"id": "A", "tickets": [12, 13], "status": "working", "pr": 20, "head": HEAD}],
        )
        for event in (
            {"type": "needs-owner", "event_id": "owner-a", "bundle": "A", "pr": 20, "head": HEAD},
            {"type": "blocked", "event_id": "blocked-a", "bundle": "A", "pr": 20, "head": HEAD},
        ):
            self.ingest_event(event)
            _, state = self.ingest_event(event)
        state["order"][0]["status"] = "gate"
        self.batch_state.write_text(json.dumps(state))
        _, state = self.ingest_event({"type": "gate-pass", "bundle": "A", "head": HEAD})
        self.assertEqual(state["order"][0]["status"], "review")
        result = self.run_wave("state", "ready", "A", "--head", HEAD, "--state-file", str(self.batch_state))
        self.assertEqual(result.returncode, 0, result.stderr)
        for event in (
            {"type": "merged", "bundle": "A", "pr": 20, "head": HEAD},
            {"type": "deployed", "window": 1, "pr": 20, "head": HEAD},
        ):
            self.ingest_event(event)
            self.ingest_event(event)
        db = json.loads(board.read_text())
        comments = db["comments"]
        self.assertEqual([body.splitlines()[0] for body in comments], [
            "Batch milestone: Needs owner (#12, #13).", "Batch milestone: Blocked (#12, #13).",
            "Batch milestone: Merged (#12, #13).", "Batch milestone: Deployed (window 1, #12, #13).",
        ])
        self.assertEqual(db["items"]["12"]["Status"], "Deployed")
        self.assertEqual(db["items"]["13"]["Status"], "Deployed")

    def test_batch_merge_and_deploy_require_the_preceding_stage(self):
        self.make_batch(
            order=[{"id": "A", "tickets": [12], "status": "draft-pr", "pr": 20, "head": HEAD}],
            deploys=[{"window": 1, "status": "todo", "bundles": ["A"]}],
        )
        original = self.batch_state.read_text()
        event_file = self.root / "event.json"
        for selector, message in (
            ({"bundle": "A"}, "bundle must be merged before deployment"),
            ({"window": 1}, "deploy window includes a bundle that has not merged"),
        ):
            with self.subTest(selector=selector):
                event_file.write_text(json.dumps({"type": "deployed", "pr": 20, "head": HEAD, **selector}))
                result = self.run_wave("ingest", str(event_file), "--state-file", str(self.batch_state))
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn(message, result.stderr)
                self.assertEqual(self.batch_state.read_text(), original)
        result, state = self.ingest_event({"type": "merged", "bundle": "A", "pr": 20, "head": HEAD})
        self.assertIn("before the bundle is ready", result.stdout)
        self.assertEqual(state, json.loads(original) | {"log": state["log"]})

    def test_batch_merge_waits_for_ready_and_child_completion_cannot_reopen_it(self):
        board = self.mock_batch_github(order=[{"id": "A", "tickets": [12], "status": "draft-pr",
                                                "pr": 20, "head": HEAD}])
        _, review = self.ingest_event({"type": "gate-pass", "bundle": "A", "head": HEAD})
        self.assertEqual(review["order"][0]["status"], "review")
        calls = self.root / "github-calls"
        before = calls.read_text()
        merge = {"type": "merged", "bundle": "A", "pr": 20, "head": HEAD}
        result, pending = self.ingest_event(merge)
        self.assertIn("before the bundle is ready", result.stdout)
        self.assertTrue(pending["log"][-1]["ignored"])
        self.assertEqual(pending, review | {"log": pending["log"]})
        self.assertEqual(calls.read_text(), before)
        self.assertEqual(json.loads(board.read_text())["comments"], [])

        pending["order"][0]["status"] = "ready"
        self.batch_state.write_text(json.dumps(pending))
        _, merged = self.ingest_event(merge | {"event_id": "confirmed-merge"})
        self.assertEqual(merged["order"][0]["status"], "merged")
        before = calls.read_text()
        result, state = self.ingest_event({"type": "child-completed", "bundle": "A", "child": "worker-a",
                                           "pr": 21, "head": SOURCE})
        self.assertIn("after bundle completion", result.stdout)
        self.assertEqual(state, merged | {"log": state["log"]})
        self.assertEqual(calls.read_text(), before)
        self.assertEqual(len(json.loads(board.read_text())["comments"]), 1)

    def test_batch_deploy_window_rejects_subset_and_replays_full_window(self):
        board = self.mock_batch_github(
            order=[{"id": "A", "tickets": [12], "status": "merged"},
                   {"id": "B", "tickets": [13], "status": "merged"}],
            deploys=[{"window": 1, "status": "todo", "bundles": ["A", "B"]}],
        )
        original = self.batch_state.read_text()
        partial = self.root / "partial.json"
        partial.write_text(json.dumps({"type": "deployed", "window": 1, "bundle": "A"}))
        result = self.run_wave("ingest", str(partial), "--state-file", str(self.batch_state))
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("a deploy event can select a window or a bundle", result.stderr)
        self.assertEqual(self.batch_state.read_text(), original)
        self.assertFalse(board.exists())

        _, state = self.ingest_event({"type": "deployed", "bundle": "A"})
        self.assertEqual(state["deploys"][0]["status"], "todo")
        self.assertEqual([row["status"] for row in state["order"]], ["deployed", "merged"])
        db = json.loads(board.read_text())
        self.assertEqual(db["items"]["12"]["Status"], "Deployed")
        self.assertEqual(db["items"]["13"]["Status"], "Merged")
        self.assertEqual([body.splitlines()[0] for body in db["comments"]],
                         ["Batch milestone: Deployed (#12)."])

        whole_window = {"type": "deployed", "window": 1}
        _, state = self.ingest_event(whole_window)
        result, replayed = self.ingest_event(whole_window)
        self.assertEqual(result.stdout, "none\n")
        self.assertEqual(replayed, state)
        self.assertEqual(state["deploys"][0]["status"], "deployed")
        self.assertEqual([row["status"] for row in state["order"]], ["deployed", "deployed"])
        db = json.loads(board.read_text())
        self.assertEqual(db["items"]["13"]["Status"], "Deployed")
        self.assertEqual([body.splitlines()[0] for body in db["comments"]],
                         ["Batch milestone: Deployed (#12).", "Batch milestone: Deployed (window 1, #12, #13)."])

    def test_batch_stale_milestones_leave_the_new_pr_head_active(self):
        board = self.mock_batch_github(
            order=[{"id": "A", "tickets": [12], "status": "working", "pr": 20, "head": SOURCE}],
        )
        _, current = self.ingest_event({"type": "child-completed", "bundle": "A", "child": "worker-a",
                                        "pr": 21, "head": HEAD, "at": "2026-01-01T11:00:00Z"})
        board_before = board.read_text()
        calls = self.root / "github-calls"
        calls_before = calls.read_text()
        for stale in (
            {"type": "merged", "bundle": "A", "pr": 21, "head": SOURCE},
            {"type": "deployed", "bundle": "A", "pr": 20, "head": HEAD},
            {"type": "deployed", "window": 1, "pr": 21, "head": SOURCE},
            {"type": "blocked", "bundle": "A", "pr": 20, "head": HEAD},
            {"type": "needs-owner", "bundle": "A", "pr": 21, "head": SOURCE},
        ):
            with self.subTest(stale=stale):
                result, state = self.ingest_event(stale | {"at": "2026-01-01T11:30:00Z"})
                self.assertEqual(result.stdout, "Confirm the milestone against the tracked PR and head for #12.\n")
                self.assertEqual(state["log"][:-1], current["log"])
                self.assertTrue(state["log"][-1]["ignored"])
                self.assertFalse(state["log"][-1]["milestone"])
                self.assertEqual((state["log"][-1]["pr"], state["log"][-1]["head"]), (stale["pr"], stale["head"]))
                self.assertEqual(state, current | {"log": state["log"]})
                self.assertEqual(board.read_text(), board_before)
                self.assertEqual(calls.read_text(), calls_before)
                current = state
        result, state = self.ingest_event({"type": "gate-pass", "bundle": "A", "head": HEAD,
                                           "at": "2026-01-01T11:20:00Z"})
        self.assertEqual(result.stdout, "Recorded gate-pass for #12.\n")
        self.assertEqual(state["order"][0]["status"], "review")

    def test_batch_github_errors_are_logged_and_replay_recovers_without_duplicate_comment(self):
        board = self.mock_batch_github()
        unavailable = self.root / "project-unavailable"
        unavailable.touch()
        lost_reply = self.root / "lose-summary-reply"
        lost_reply.touch()
        event = {"type": "blocked", "event_id": "blocked-a", "bundle": "A"}
        result, state = self.ingest_event(event)
        self.assertEqual(result.stdout, "Decide how to unblock work for #12, #13.\n")
        self.assertEqual(result.stderr, "")
        self.assertEqual(state["order"][0]["status"], "blocked")
        self.assertEqual({error["target"] for error in state["github_errors"]}, {"board", "summary"})
        self.assertNotIn("PRIVATE GH DIAGNOSTIC", self.batch_state.read_text())
        unavailable.unlink()
        lost_reply.unlink()
        result, state = self.ingest_event(event)
        self.assertEqual(result.stdout, "none\n")
        self.assertEqual(len(state["log"]), 1)
        db = json.loads(board.read_text())
        self.assertEqual(db["items"]["12"]["Status"], "Blocked")
        self.assertEqual(len(db["comments"]), 1)

    def test_batch_board_recovers_successful_and_uncertain_fields_after_partial_write(self):
        board = self.mock_batch_github(order=[{"id": "A", "tickets": [12], "status": "working", "est": "2 h"}])
        completion = {"type": "child-completed", "bundle": "A", "child": "worker-a"}
        self.ingest_event(completion | {"at": "2026-01-01T11:00:00Z"})
        lost_reply = self.root / "lose-field-reply"
        lost_reply.write_text("ETA")
        _, state = self.ingest_event({"type": "blocked", "bundle": "A", "at": "2026-01-01T11:30:00Z"})
        self.assertEqual(state["github_errors"][-1]["target"], "board")
        item = json.loads(board.read_text())["items"]["12"]
        self.assertEqual((item["Status"], item["Actual"], item["ETA"]), ("Blocked", "1.5 h", "—"))

        lost_reply.unlink()
        calls = self.root / "github-calls"
        first_call_count = len(calls.read_text().splitlines())
        self.ingest_event(completion | {"at": "2026-01-01T11:30:00Z"})
        item = json.loads(board.read_text())["items"]["12"]
        self.assertEqual((item["Status"], item["Actual"], item["ETA"]), ("Working", "1.5 h", "2026-01-01T12:00Z"))
        writes = [json.loads(line) for line in calls.read_text().splitlines()[first_call_count:]]
        fields = [args[args.index("--field-id") + 1] for args in writes if args[1] == "item-edit"]
        self.assertCountEqual(fields, ["Status", "ETA"])

    def test_repeatable_batch_events_distinguish_attempts_from_replays(self):
        self.make_batch(order=[{"id": "A", "tickets": [12], "status": "gate", "head": HEAD}])
        event_file = self.root / "event.json"
        for index, kind in enumerate(("gate-fail", "blocked", "needs-owner")):
            with self.subTest(kind=kind):
                event = {"type": kind, "bundle": "A", "head": HEAD}
                event_file.write_text(json.dumps(event))
                result = self.run_wave("ingest", str(event_file), "--state-file", str(self.batch_state))
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn("needs an event_id or at timestamp", result.stderr)

                first = event | {"at": f"2026-01-01T11:0{index}:00.100Z"}
                result, state = self.ingest_event(first)
                self.assertNotEqual(result.stdout, "none\n")
                result, replay = self.ingest_event(first)
                self.assertEqual(result.stdout, "none\n")
                self.assertEqual(replay, state)

                second = event | {"at": f"2026-01-01T11:0{index}:00.200Z"}
                result, state = self.ingest_event(second)
                self.assertNotEqual(result.stdout, "none\n")
                self.assertFalse(state["log"][-1]["ignored"])
                self.assertNotEqual(state["log"][-1]["event"], state["log"][-2]["event"])

    def test_batch_without_github_configuration_keeps_ingest_local(self):
        self.make_batch()
        _, state = self.ingest_event({"type": "blocked", "event_id": "blocked-a", "bundle": "A"})
        self.assertTrue(state["log"][-1]["milestone"])
        self.assertEqual(state["github_errors"], [])
        self.assertNotIn("github_sync", state)
        self.assertFalse((self.root / "calls").exists())

    def calls(self):
        return (self.root / "calls").read_text()

    def test_gate_summary_from_evidence(self):
        result = self.run_wave("gate-run", "--base", "old-base", WAVE_MAX_LOAD="10000")
        self.assertEqual(result.returncode, 1, result.stderr)
        summary = json.loads(result.stdout)
        self.assertEqual(summary["result"], "FAIL")
        self.assertEqual(summary["verifySeconds"], 6)
        self.assertEqual(summary["laneSeconds"], {"unit": 3})
        self.assertEqual(summary["failingTests"], ["tests/example.test.ts > rejects bad input"])
        self.assertTrue((self.root / summary["evidenceDir"] / "gate-run.json").is_file())
        self.assertIn("gate progress", result.stderr)
        self.assertLess(self.calls().index("flock"), self.calls().index("rebase"))

    def test_signal_termination_uses_shell_exit_code(self):
        self.install("scripts/gate.sh", 'kill -KILL "$$"')
        result = self.run_wave("gate-run", "--base", "old-base", WAVE_MAX_LOAD="10000")
        self.assertEqual(json.loads(result.stdout)["exitCode"], 137)
        self.assertEqual(result.returncode, 137)

    def test_gate_passes_worktree_relative_evidence_path(self):
        self.run_wave("gate-run", "--base", "old-base", WAVE_MAX_LOAD="10000")
        evidence_arg = (self.root / "gate-evidence-arg").read_text().strip()
        self.assertRegex(evidence_arg, r"^reports/private/gate/[^/]+$")

    def test_gate_preflight_load_lock_and_conflict(self):
        for env, message in [
            ({"WAVE_MAX_LOAD": "0"}, "positive finite number"),
            ({"WAVE_MAX_LOAD": "10000", "TEST_LOCK": "1"}, "acquire gate lock"),
            ({"WAVE_MAX_LOAD": "10000", "TEST_CONFLICT": "1"}, "rebase stopped"),
        ]:
            with self.subTest(env=env):
                result = self.run_wave("gate-run", "--base", "old-base", **env)
                self.assertEqual(result.returncode, 1)
                self.assertIn(message, result.stderr)
                self.assertEqual(json.loads(result.stdout)["result"], "REFUSED")
                self.assertNotIn("scripts/gate.sh", self.calls())

    def test_gate_refuses_busy_host_before_lock(self):
        run_with_load = (
            "import os, runpy, sys; os.getloadavg = lambda: (3.0, 0, 0); "
            "sys.argv = sys.argv[1:]; runpy.run_path(sys.argv[0], run_name='__main__')"
        )
        result = subprocess.run(
            [sys.executable, "-B", "-c", run_with_load, str(HERE / "wave"), "gate-run", "--base", "old-base"],
            cwd=self.root, env=self.env | {"WAVE_MAX_LOAD": "2"}, text=True, capture_output=True,
        )
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("host load 3.00", result.stderr)
        self.assertEqual(json.loads(result.stdout)["result"], "REFUSED")
        self.assertNotIn("flock", self.calls())

    def test_gate_carry_over_calls_status_protocol(self):
        self.install("bin/node", 'test "$*" = "scripts/dev/check-doc-links.mjs"')
        self.install("scripts/gate-status.sh", f"""
            case "$*" in
              'records-diff --from {BASE} --to {HEAD}') echo logs/delivery/2026-11.md ;;
              'carry-over --from {BASE} --to {HEAD} --record prior') ;;
              *) exit 99 ;;
            esac
        """)
        (self.root / "prior").mkdir()
        (self.root / "prior/gate-run.json").write_text(json.dumps({"head": BASE, "result": "PASS"}))
        result = self.run_wave("gate-run", "--carry-over", "prior")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["gatedHead"], BASE)
        self.assertIn("scripts/gate-status.sh carry-over", self.calls())
        self.assertNotIn(" rebase ", self.calls())

    def merge_fixture(self):
        pr = {
            "head": {"sha": HEAD, "ref": "task/384-wave", "repo": {"full_name": "example/repo"}},
            "base": {"ref": "main"}, "state": "open", "draft": False, "merged": False,
        }
        review = {"author_association": "OWNER",
                  "body": f"## Review record\n\nReviewed head: `{HEAD}`\n\nMerge verdict: APPROVED"}
        self.install("bin/gh", f"""
            case "$*" in
              'api repos/example/repo/pulls/12')
                if [ -f "$HOME/pushed" ]; then
                  if [ -n "$TEST_NEVER_MERGED" ] ||
                     {{ [ -n "$TEST_DELAY_MERGED" ] && [ ! -f "$HOME/post-push-pr-read" ]; }}; then
                    touch "$HOME/post-push-pr-read"
                    printf '%s\n' '{json.dumps(pr)}'
                  else
                    printf '%s\n' '{json.dumps(pr | {"state": "closed", "merged": True})}'
                  fi
                elif [ -n "$TEST_HEAD_MOVED" ] && [ -f "$HOME/rechecked-status" ]; then
                  echo '{json.dumps(pr | {"head": pr["head"] | {"sha": MOVED}})}'
                else
                  printf '%s\n' '{json.dumps(pr)}'
                fi ;;
              'api --paginate repos/example/repo/commits/{SOURCE}/statuses')
                if [ -f "$HOME/read-source" ] && [ -n "$TEST_SOURCE_CHANGED" ]; then
                  echo '[{{"id":4,"context":"scopesigma/gate","state":"failure","created_at":"2026-11-18T12:00:00Z","description":"full FAIL · rerun"}}]'
                else
                  touch "$HOME/read-source"
                  printf '[{{"id":1,"context":"scopesigma/gate","state":"success","created_at":"2026-11-18T10:00:00Z","description":"%s"}}]\n' \
                    "${{TEST_SOURCE_DESCRIPTION:-full PASS · evidence}}"
                fi ;;
              'api --paginate repos/example/repo/commits/{HEAD}/statuses')
                if [ -f "$HOME/read-status" ]; then touch "$HOME/rechecked-status"; fi
                touch "$HOME/read-status"
                if [ -n "$TEST_GATE_STATUSES" ]; then
                  printf '%s\n' "$TEST_GATE_STATUSES"
                elif [ -n "$TEST_GATE_CHANGED" ] && [ -f "$HOME/rechecked-status" ]; then
                  echo '[{{"id":3,"context":"scopesigma/gate","state":"failure","created_at":"2026-11-18T12:00:00Z","description":"full FAIL · rerun"}}]'
                else
                  printf '[{{"id":2,"context":"scopesigma/gate","state":"%s","created_at":"2026-11-18T11:00:00Z","description":"%s"}}]\n' \
                    "${{TEST_GATE_STATE:-success}}" "${{TEST_GATE_DESCRIPTION:-full PASS (complete) · reports/private/gate/run}}"
                fi ;;
              'api --paginate repos/example/repo/pulls/12/reviews') printf '%s\n' "${{TEST_REVIEWS:-[]}}" ;;
              'api --paginate repos/example/repo/issues/12/comments')
                if [ -z "$TEST_NO_REVIEW" ]; then
                  printf '%s\n' '{json.dumps([review])}'
                else
                  echo '[]'
                fi ;;
              'api --paginate graphql '*)
                if [ -n "$TEST_GRAPHQL" ]; then printf '%s\n' "$TEST_GRAPHQL"
                else printf '%s\n' '{{"data":{{"repository":{{"pullRequest":{{"reviewThreads":{{"nodes":[]}}}}}}}}}}'
                fi ;;
              'api --paginate repos/example/repo/issues/384/comments') echo '[]' ;;
              'api repos/example/repo/issues/384')
                printf '%s\n' '{{"body":"Protected paths: README.md","labels":[{{"name":"ready-for-agent"}}]}}' ;;
              *) echo "unexpected gh: $*" >&2; exit 99 ;;
            esac
        """)
        git_stub = (self.root / "bin/git").read_text().split("\n", 2)[2]
        git_stub = git_stub.replace("'rev-parse --git-dir') echo /checkout/git/worktrees/wave ;;",
                                    "'rev-parse --git-dir') echo /checkout/git ;;")
        git_stub = git_stub.replace(f"""'rev-parse origin/main') echo "{BASE}" ;;""",
                                    f"""'rev-parse --verify refs/remotes/origin/main') if [ -f "$HOME/pushed" ]; then echo "${{TEST_POST_PUSH_MAIN:-{HEAD}}}"; else echo "{BASE}"; fi ;;""")
        git_stub = git_stub.replace(f"""'rev-parse HEAD') echo "{HEAD}" ;;""",
                                    f"""'rev-parse HEAD') if [ -f "$HOME/merged" ]; then echo "{HEAD}"; elif [ -f "$HOME/caught-up" ]; then echo "{BASE}"; else echo "${{TEST_LOCAL_MAIN:-{BASE}}}"; fi ;;""")
        git_stub = git_stub.replace("""              *) echo "unexpected git: $*" """, f"""
              'rev-parse FETCH_HEAD') echo "{HEAD}" ;;
              'diff --name-only --no-renames -z '*)
                printf '%s' "${{TEST_PATH:-$TEST_PROTECTED}}"; test -z "${{TEST_PATH:-$TEST_PROTECTED}}" || printf '\\000' ;;
              'diff --name-status --no-renames -z '*)
                if [ -n "$TEST_NEW_PATH" ]; then printf 'A\\000%s\\000' "$TEST_NEW_PATH"
                elif [ -n "$TEST_DELETED_PATH" ]; then printf 'D\\000%s\\000' "$TEST_DELETED_PATH"
                elif [ -n "$TEST_PATH" ]; then printf 'M\\000%s\\000' "$TEST_PATH"; fi ;;
              'ls-tree -r --name-only -z {HEAD} -- docs/adr drizzle')
                printf '%s\\000' docs/adr/ADR-093-latest.md drizzle/0025_latest.sql \\
                  docs/adr/ADR-092-earlier.md drizzle/0024_earlier.sql ;;
              'ls-tree -r --name-only -z '*)
                printf '%s' "$TEST_MAIN_PATH"; test -z "$TEST_MAIN_PATH" || printf '\\000' ;;
              'show {BASE}:docs/02_DECISION_REGISTER.md') echo '| D-174 | existing row |' ;;
              'show {HEAD}:docs/02_DECISION_REGISTER.md')
                test -z "$TEST_NUMBER_FAILURE" || exit 1
                printf '%b\\n' "${{TEST_DECISIONS:-| D-174 | existing row |}}" ;;
              'show {HEAD}:{HANDOFF}')
                if [ -f "$HOME/handoff" ]; then cat "$HOME/handoff"
                else printf '%s\\n' '{HANDOFF_HEADER}' '{NEXT_FREE}'; fi ;;
              'show -s --format=%cs {HEAD}') echo '2026-11-18' ;;
              'show {BASE}:{HANDOFF}') cat "$HOME/base-handoff" ;;
              'merge --ff-only {BASE}') touch "$HOME/caught-up" ;;
              'merge --ff-only {HEAD}') touch "$HOME/merged" ;;
              '-c push.followTags=false push origin {HEAD}:refs/heads/main') touch "$HOME/pushed" ;;
              'remote get-url --push --all origin') echo git@github.com:example/repo.git ;;
              'rev-parse --disambiguate={BASE[:12]}') echo "{BASE}" ;;
              'rev-parse --disambiguate={SOURCE[:12]}') echo "$TEST_SOURCE_SHA" ;;
              'tag --points-at {HEAD} --list v[0-9]* --sort=refname') printf '%s' "$TEST_TAG" ;;
              'ls-tree --name-only {BASE} -- src/verification/gate-classification.mjs')
                if [ -n "$TEST_JS_CLASSIFIER" ]; then echo src/verification/gate-classification.mjs; fi ;;
              'show {BASE}:src/verification/gate-classification.mjs') ;;
              'show {BASE}:src/verification/gate-tier.ts') ;;
              'show {BASE}:config/gate/gate-map.json') echo '{{}}' ;;
              'ls-remote --tags origin v[0-9]*') printf '%b' "$TEST_REMOTE_TAGS" ;;
              'ls-remote --exit-code --heads origin refs/heads/main') echo "${{TEST_REMOTE_MAIN:-{BASE}}} refs/heads/main" ;;
              'cat-file -e '*) ;;
              'diff --no-renames --name-only -z '*)
                printf '%s' "$TEST_RECORD_DIFF"; test -z "$TEST_RECORD_DIFF" || printf '\\000' ;;
              'ls-remote --exit-code --heads origin refs/heads/task/384-wave')
                if [ -f "$HOME/branch-gone" ]; then exit 2; fi
                echo "{HEAD} refs/heads/task/384-wave" ;;
              'push --force-with-lease=refs/heads/task/384-wave:{HEAD} origin --delete task/384-wave'|\
              'push --force-with-lease=refs/heads/task/384-wave:{HEAD} origin --delete refs/heads/task/384-wave')
                if [ -f "$HOME/same-named-tag" ]; then
                  touch "$HOME/branch-gone"
                  if [ "$5" = task/384-wave ]; then
                    rm "$HOME/same-named-tag"
                    exit 0
                  fi
                  echo ' ! [rejected]        (delete) -> task/384-wave (stale info)' >&2
                  exit 1
                fi
                if [ -n "$TEST_DELETE_ERROR" ]; then
                  if [ "$TEST_DELETE_ERROR" = 'remote ref does not exist' ] || [ -n "$TEST_DELETE_GONE" ]; then touch "$HOME/branch-gone"; fi
                  printf "error: unable to delete '%s': %s\\n" "$5" "$TEST_DELETE_ERROR" >&2
                  echo "error: failed to push some refs" >&2
                  exit 1
                fi ;;
              *) echo "unexpected git: $*" """)
        git_stub = git_stub.replace(
            "'merge-base --is-ancestor '*",
            f"""'merge-base --is-ancestor {SOURCE} {HEAD}'|'merge-base --is-ancestor {SOURCE[:8]} {HEAD}')
                exit "${{TEST_SOURCE_ANCESTRY:-0}}" ;;
              'merge-base --is-ancestor {MOVED[:8]} {HEAD}'|'merge-base --is-ancestor {MOVED} {HEAD}') exit 1 ;;
              'merge-base --is-ancestor {MISSING_REPLACEMENT} {HEAD}') exit 128 ;;
              'rev-parse --verify --quiet --end-of-options {SOURCE}^{{commit}}'|\
              'rev-parse --verify --quiet --end-of-options {SOURCE[:8]}^{{commit}}') echo "{SOURCE}" ;;
              'rev-parse --verify --quiet --end-of-options {MOVED}^{{commit}}'|\
              'rev-parse --verify --quiet --end-of-options {MOVED[:8]}^{{commit}}') echo "{MOVED}" ;;
              'merge-base --is-ancestor '*""",
        )
        self.install("bin/git", git_stub)
        # Derive the tier from the paths actually passed in, so a caller that
        # ignores or replaces the PR's paths cannot pass these tests.
        self.install("bin/node", """python3 -I -c '
import json, sys
data = json.load(sys.stdin)
paths = data["paths"]
if data["releaseTag"]: print("full")
elif paths and all(p.startswith("docs/") for p in paths): print("none")
elif paths and all(p.startswith("src/app/styles/") for p in paths): print("change")
else: print("full")'""")

    def assert_no_push(self):
        self.assertNotRegex(self.calls(), r"(?m)^bin/git (?:-c \S+ )*push(?: |$)")

    def train_fixture(self, *, rebases=False):
        self.merge_fixture()
        original = SOURCE if rebases else HEAD
        git = (self.root / "bin/git").read_text().split("\n", 2)[2]
        git = git.replace("'rev-parse --git-dir') echo /checkout/git ;;",
                          "'rev-parse --git-dir') echo /checkout/git/worktrees/wave ;;")
        git = git.replace("'rev-parse HEAD') if [ -f",
                          f"'rev-parse HEAD') if [ ! -f \"$HOME/rebased\" ]; then echo {original}; elif [ -f")
        git = git.replace(f'${{TEST_LOCAL_MAIN:-{BASE}}}', HEAD)
        git = git.replace('exit "${TEST_CONFLICT:-0}"',
                          'test -z "$TEST_CONFLICT" || exit 1; touch "$HOME/rebased"')
        git = git.replace("'fetch origin'*)", f"""
          'rev-parse --verify --end-of-options {BASE}^{{commit}}') echo {BASE} ;;
          '-c push.followTags=false push --force-with-lease=refs/heads/task/384-wave:{original} origin {HEAD}:refs/heads/task/384-wave')
            touch "$HOME/task-pushed" ;;
          'ls-remote --heads origin refs/heads/task/384-wave'|'ls-remote --exit-code --heads origin refs/heads/task/384-wave')
            if [ -n "$TEST_REMOTE_MOVED" ] && [ -f "$HOME/rebased" ]; then echo {MOVED} refs/heads/task/384-wave
            elif [ -f "$HOME/task-pushed" ]; then echo {HEAD} refs/heads/task/384-wave
            else echo {original} refs/heads/task/384-wave; fi ;;
          'fetch origin'*)""")
        self.install("bin/git", git)
        gh = (self.root / "bin/gh").read_text().split("\n", 2)[2]
        pr = {"head": {"sha": original, "ref": "task/384-wave", "repo": {"full_name": "example/repo"}},
              "base": {"ref": "main"}, "state": "open", "draft": False, "merged": False}
        start = gh.index("'api repos/example/repo/pulls/12')")
        end = gh.index("'api --paginate", start)
        gh = gh[:start] + f"""
          'api repos/example/repo/pulls/12')
            if [ -f "$HOME/task-pushed" ]; then sha={HEAD}; else sha={original}; fi
            printf '%s\\n' '{json.dumps(pr)}' | sed "s/{original}/$sha/;s/\\"draft\\": false/\\"draft\\": ${{TEST_DRAFT:-false}}/" ;;
          """ + gh[end:]
        self.install("bin/gh", gh.replace('if [ -n "$TEST_GATE_STATUSES" ]; then',
                                          'if [ -n "$TEST_GATE_STATUSES" ] && [ ! -f "$HOME/status-posted" ]; then'))
        gate = (self.root / "scripts/gate.sh").read_text().split("\n", 2)[2]
        self.install("scripts/gate.sh", f"""
            if [ -f "$HOME/during-gate.json" ]; then
              {shlex.quote(sys.executable)} -I {shlex.quote(str(HERE / "wave"))} ingest \
                "$HOME/during-gate.json" --state-file "$HOME/batch.json" || exit 99
              rm "$HOME/during-gate.json"
            fi
            case "$TEST_GATE_RECORD" in
              truncated) printf '{{' > "$GATE_EVIDENCE/gate-run.json"; exit 1 ;;
              missing) exit 1 ;;
            esac
            if [ -n "$TEST_GREEN" ]; then
              mkdir -p "$GATE_EVIDENCE"
              printf '%s\\n' '{{"head":"{HEAD}","tier":"full","result":"PASS","startedAt":"'"$TEST_GATE_START"'"}}' \
                > "$GATE_EVIDENCE/gate-run.json"
              exit 0
            fi
            {gate}
        """)
        self.install("scripts/gate-status.sh", f"""
            test "$1" = from-record && test -z "$TEST_STATUS_FAILURE" || exit 1
            echo '{{"outcome":"posted","sha":"{HEAD}"}}' > "$2/gate-status.json"
            touch "$HOME/status-posted"
        """)
        self.make_batch()
        self.ingest_event({"type": "child-completed", "bundle": "A", "child": "worker",
                           "pr": 12, "head": original})

    def run_train(self, attempt="one", *flags, **env):
        env.setdefault("TEST_GATE_START", "2026-11-19T10:00:00Z")
        result = self.run_wave("train-step", "A", "--attempt", attempt, *flags, "--state-file",
                               str(self.batch_state), WAVE_MAX_LOAD="10000", **env)
        return result, json.loads(self.batch_state.read_text())["order"][0]

    def test_train_attempt_head_attribution_and_retry(self):
        cases = [
            # Name, gate options, wake type, and whether the attempt has a parsed gate result.
            ("pass", {"TEST_GREEN": "1"}, None, "PASS"),
            ("red", {}, "gate-fail", "FAIL"),
            ("truncated", {"TEST_GATE_RECORD": "truncated"}, "gate-fail", None),
            ("missing", {"TEST_GATE_RECORD": "missing"}, "gate-fail", None),
            ("conflict after rebase", {"TEST_CONFLICT": "1"}, "rebase-conflict", None),
            ("publication refused", {"TEST_GREEN": "1", "TEST_STATUS_FAILURE": "1"}, "merge-check", "PASS"),
            ("concurrent ingest", {"TEST_GREEN": "1"}, "merge-check", "PASS"),
        ]
        for name, options, wake_type, result_type in cases:
            with self.subTest(name=name):
                self.new_fixture()
                self.train_fixture(rebases=True)
                _, state = self.ingest_event({"type": "gate-pass", "head": SOURCE, "pr": 12, "bundle": "A"})
                passing = state["order"][0]["results"]["gate"][SOURCE]
                if name == "conflict after rebase":
                    self.assertEqual(self.run_train("seed-red")[0].returncode, 1)
                if name == "concurrent ingest":
                    (self.root / "during-gate.json").write_text(json.dumps({
                        "type": "child-completed", "child": "fixer", "pr": 12, "head": MOVED, "bundle": "A",
                    }))
                result, row = self.run_train(**options)
                attempt = row["train"]["one"]
                self.assertEqual(attempt["rebasedHead"], HEAD)
                self.assertEqual(attempt["gate"] and (attempt["gate"]["head"], attempt["gate"]["result"]),
                                 (HEAD, result_type) if result_type else None)
                self.assertEqual(row["results"]["gate"][SOURCE], passing)
                published = name in ("pass", "publication refused")
                self.assertEqual(attempt["publishedHead"], HEAD if published else None)
                self.assertEqual((self.root / "task-pushed").exists(), published)
                if wake_type is None:
                    self.assertEqual((result.returncode, result.stdout), (0, ""), result.stderr)
                    self.assertEqual((row["status"], row["gate_result"]["head"]), ("ready", HEAD))
                    self.assertEqual(attempt["outcome"], "merge-queued")
                else:
                    self.assertEqual(result.returncode, 1, result.stderr)
                    wake = json.loads(result.stdout)
                    self.assertEqual((wake["type"], wake["head"]), (wake_type, HEAD))
                    self.assertEqual(attempt["wake"], wake)
                    if name == "concurrent ingest":
                        self.assertEqual((row["head"], row["gate_result"]), (MOVED, None))
                    else:
                        self.assertEqual((row["head"], row["gate_result"]["result"]), (SOURCE, "PASS"))
                self.assertEqual(self.run_train()[0].stdout, "")
                if wake_type:
                    gates = self.calls().count("scripts/gate.sh ")
                    retry, row = self.run_train("retry", TEST_GREEN="1")
                    if name == "concurrent ingest":
                        self.assertEqual(retry.returncode, 1)
                        self.assertIn("checkout does not match", retry.stderr)
                        self.assertEqual(self.calls().count("scripts/gate.sh "), gates)
                    else:
                        self.assertEqual((retry.returncode, retry.stdout), (0, ""), retry.stderr)
                        self.assertEqual((row["status"], row["head"]), ("ready", HEAD))
                        self.assertEqual(self.calls().count("scripts/gate.sh "), gates + (not published))

    def test_train_rebased_green_pushes_publishes_checks_and_queues_once(self):
        self.train_fixture(rebases=True)
        result, row = self.run_train(TEST_GREEN="1")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "")
        self.assertEqual((row["status"], row["head"], row["gate_result"]["statusPosted"]), ("ready", HEAD, True))
        self.assertEqual(row["train"]["one"]["outcome"], "merge-queued")
        calls = self.calls()
        push = calls.index(f"push --force-with-lease=refs/heads/task/384-wave:{SOURCE}")
        publish = calls.index("scripts/gate-status.sh from-record")
        check = calls.rindex(f"commits/{HEAD}/statuses")
        self.assertLess(push, publish)
        self.assertLess(publish, check)
        self.assertNotIn(":refs/heads/main", calls)
        self.assertEqual(self.run_train(TEST_GREEN="1")[0].stdout, "")
        self.assertEqual(self.calls(), calls + "bin/git rev-parse --show-toplevel\n")

    def test_train_draft_queues_review_then_reuses_gate_for_merge_check(self):
        self.train_fixture()
        result, row = self.run_train(TEST_GREEN="1", TEST_DRAFT="true", TEST_NO_REVIEW="1")
        self.assertEqual((result.returncode, result.stdout), (0, ""), result.stderr)
        self.assertEqual(row["status"], "review")
        self.assertEqual(row["train"]["one"]["outcome"], "review-queued")
        self.assertIn(f"commits/{HEAD}/statuses", self.calls())
        self.assertNotIn("pulls/12/reviews", self.calls())
        result, row = self.run_train(TEST_GREEN="1")
        self.assertEqual((result.returncode, result.stdout), (0, ""), result.stderr)
        self.assertEqual(row["status"], "ready")
        self.assertEqual(self.calls().count("scripts/gate.sh "), 1)
        self.assert_no_push()

    def test_train_red_wakes_once_and_explicit_retry_gates_again(self):
        self.train_fixture(rebases=True)
        _, before = self.ingest_event({"type": "gate-pass", "head": SOURCE, "pr": 12, "bundle": "A"})
        result, row = self.run_train()
        self.assertEqual(result.returncode, 1, result.stderr)
        wake = json.loads(result.stdout)
        self.assertEqual((wake["type"], wake["head"]), ("gate-fail", HEAD))
        self.assertEqual(wake["failingCommands"], ["pnpm test / unit-without-F19"])
        self.assertEqual(wake["failingTests"], ["tests/example.test.ts > rejects bad input"])
        self.assertEqual((row["status"], row["head"]), ("review", SOURCE))
        self.assertEqual(row["gate_result"], before["order"][0]["gate_result"])
        self.assertEqual(row["results"]["gate"], before["order"][0]["results"]["gate"])
        attempt = row["train"]["one"]
        self.assertEqual((attempt["gate"]["head"], attempt["gate"]["result"]), (HEAD, "FAIL"))
        self.assertEqual(attempt["wake"], wake)
        self.assert_no_push()
        self.assertEqual(self.run_train()[0].stdout, "")
        result, row = self.run_train("two", TEST_GREEN="1")
        self.assertEqual((result.returncode, result.stdout), (0, ""), result.stderr)
        self.assertEqual(row["status"], "ready")
        self.assertEqual(self.calls().count("scripts/gate.sh "), 2)

    def assert_train_wakes_after_concurrent_ingest(self, event, stage, head):
        self.train_fixture()
        (self.root / "during-gate.json").write_text(json.dumps(event | {"bundle": "A"}))
        result, row = self.run_train()
        self.assertEqual(result.returncode, 1, result.stderr)
        wake = json.loads(result.stdout)
        self.assertEqual((wake["type"], wake["head"]), ("gate-fail", HEAD))
        self.assertIn("tracked draft changed", wake["error"])
        self.assertEqual((row["status"], row["head"], row["gate_result"]), (stage, head, None))
        self.assertEqual(row["train"]["one"]["wake"], wake)
        self.assertEqual(row["train"]["one"]["gate"]["result"], "FAIL")
        self.assertEqual(self.run_train()[0].stdout, "")
        self.assert_no_push()

    def test_train_persists_one_wake_when_ingest_supersedes_the_draft_during_gate(self):
        self.assert_train_wakes_after_concurrent_ingest(
            {"type": "child-completed", "child": "fixer", "pr": 12, "head": MOVED}, "draft-pr", MOVED)

    def test_train_persists_one_wake_when_ingest_blocks_the_bundle_during_gate(self):
        self.assert_train_wakes_after_concurrent_ingest(
            {"type": "blocked", "event_id": "blocked-during-gate"}, "blocked", HEAD)

    def test_train_conflict_wakes_once_without_gate_or_push(self):
        self.train_fixture()
        result, row = self.run_train(TEST_CONFLICT="1")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(json.loads(result.stdout)["type"], "rebase-conflict")
        self.assertEqual(row["gate_result"]["result"], "REFUSED")
        self.assertEqual(self.run_train(TEST_CONFLICT="1")[0].stdout, "")
        self.assertNotIn("scripts/gate.sh ", self.calls())
        self.assert_no_push()

    def test_train_retry_conflict_stays_on_the_rebased_head_and_preserves_the_tracked_pass(self):
        self.train_fixture(rebases=True)
        _, before = self.ingest_event({"type": "gate-pass", "head": SOURCE, "pr": 12, "bundle": "A"})
        result, row = self.run_train()
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(row["train"]["one"]["gate"]["head"], HEAD)
        result, row = self.run_train("two", TEST_CONFLICT="1")
        self.assertEqual(result.returncode, 1, result.stderr)
        wake = json.loads(result.stdout)
        self.assertEqual((wake["type"], wake["head"]), ("rebase-conflict", HEAD))
        self.assertEqual(row["train"]["two"]["wake"], wake)
        self.assertEqual((row["status"], row["head"]), ("review", SOURCE))
        self.assertEqual(row["gate_result"], before["order"][0]["gate_result"])
        self.assertEqual(row["results"]["gate"], before["order"][0]["results"]["gate"])
        self.assertEqual(self.run_train("two")[0].stdout, "")
        self.assertEqual(self.calls().count("scripts/gate.sh "), 1)
        self.assert_no_push()

    def test_train_merge_check_refusal_wakes_once_then_rechecks_without_gate(self):
        self.train_fixture()
        result, row = self.run_train(TEST_GREEN="1", TEST_NO_REVIEW="1")
        self.assertEqual(result.returncode, 1, result.stderr)
        wake = json.loads(result.stdout)
        self.assertEqual(wake["type"], "merge-check")
        self.assertIn("review", wake["error"].lower())
        self.assertEqual(row["status"], "review")
        self.assertEqual(self.run_train(TEST_GREEN="1")[0].stdout, "")
        result, row = self.run_train("two", TEST_GREEN="1")
        self.assertEqual((result.returncode, result.stdout), (0, ""), result.stderr)
        self.assertEqual(row["status"], "ready")
        self.assertEqual(self.calls().count("scripts/gate.sh "), 1)
        self.assertEqual(self.calls().count("scripts/gate-status.sh from-record"), 1)
        self.assert_no_push()

    def test_train_failed_publication_retries_pinned_evidence_without_a_second_push(self):
        self.train_fixture(rebases=True)
        result, row = self.run_train(TEST_GREEN="1", TEST_STATUS_FAILURE="1")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(json.loads(result.stdout)["type"], "merge-check")
        self.assertEqual(row["head"], SOURCE)
        self.assertNotIn("pulls/12/reviews", self.calls())
        result, row = self.run_train("two", TEST_GREEN="1")
        self.assertEqual((result.returncode, result.stdout), (0, ""), result.stderr)
        self.assertEqual(row["status"], "ready")
        self.assertEqual(self.calls().count("scripts/gate.sh "), 1)
        self.assertEqual(self.calls().count("push --force-with-lease="), 1)

    def test_train_explicit_regate_replaces_stale_passing_evidence(self):
        self.train_fixture()
        result, row = self.run_train(TEST_GREEN="1", TEST_GATE_STATE="failure")
        self.assertEqual(json.loads(result.stdout)["type"], "merge-check")
        previous = row["gate_result"]["evidenceDir"]
        result, row = self.run_train("two", "--regate", TEST_GREEN="1")
        self.assertEqual((result.returncode, result.stdout), (0, ""), result.stderr)
        self.assertEqual(row["status"], "ready")
        self.assertNotEqual(row["gate_result"]["evidenceDir"], previous)
        self.assertEqual(self.calls().count("scripts/gate.sh "), 2)
        self.assert_no_push()

    def test_train_same_head_regate_without_a_readable_record_fails_the_ready_bundle(self):
        for record in ("missing", "truncated"):
            with self.subTest(record=record):
                self.new_fixture()
                self.train_fixture()
                result, row = self.run_train(TEST_GREEN="1")
                self.assertEqual((result.returncode, row["status"]), (0, "ready"), result.stderr)
                result, row = self.run_train("two", "--regate", TEST_GATE_RECORD=record)
                self.assertEqual(result.returncode, 1, result.stderr)
                wake = json.loads(result.stdout)
                self.assertEqual((wake["type"], wake["head"]), ("gate-fail", HEAD))
                self.assertEqual(row["train"]["two"]["wake"], wake)
                self.assertEqual((row["status"], row["head"]), ("gate-failed", HEAD))
                self.assertEqual(row["gate_result"]["result"], "REFUSED")
                self.assertNotEqual(row.get("next_action"), "Merge the approved PR")
                self.assertNotEqual(row["train"]["two"].get("outcome"), "merge-queued")
                self.assertEqual(self.run_train("two", "--regate")[0].stdout, "")
                result, row = self.run_train("three", "--regate", TEST_GREEN="1")
                self.assertEqual((result.returncode, result.stdout), (0, ""), result.stderr)
                self.assertEqual((row["status"], row["gate_result"]["result"]), ("ready", "PASS"))
                self.assertEqual(self.calls().count("scripts/gate.sh "), 3)
                self.assert_no_push()

    def test_train_ready_pr_returned_to_draft_requeues_review_instead_of_merge(self):
        self.train_fixture()
        result, row = self.run_train(TEST_GREEN="1")
        self.assertEqual((result.returncode, row["status"]), (0, "ready"), result.stderr)
        result, row = self.run_train("two", TEST_GREEN="1", TEST_DRAFT="true", TEST_NO_REVIEW="1")
        self.assertEqual((result.returncode, result.stdout), (0, ""), result.stderr)
        self.assertEqual(row["train"]["two"]["outcome"], "review-queued")
        self.assertEqual((row["status"], row["next_action"]), ("review", "Request review of the gated head"))
        self.assertNotEqual(json.loads(self.batch_state.read_text())["next"], "Merge the approved PR")
        result, row = self.run_train("two", TEST_GREEN="1")
        self.assertEqual((result.returncode, result.stdout), (0, ""), result.stderr)
        self.assertEqual((row["status"], row["train"]["two"]["outcome"]), ("ready", "merge-queued"))
        self.assertEqual(self.calls().count("scripts/gate.sh "), 1)
        self.assert_no_push()

    def test_train_replay_completes_a_draft_failure_interrupted_after_the_wake(self):
        self.train_fixture()
        result, row = self.run_train(TEST_GREEN="1")
        self.assertEqual((result.returncode, row["status"]), (0, "ready"), result.stderr)
        # Stop the process when it writes the draft's failure, after the wake is saved.
        interrupted = subprocess.run(
            [sys.executable, "-I", "-c", """
import runpy, sys
sys.argv = sys.argv[1:]
main = runpy.run_path(sys.argv[0])["main"]
record = main.__globals__["record_batch_event"]
def crash(path, event, **options):
    if event["type"] == "gate-fail":
        raise SystemExit(9)
    return record(path, event, **options)
main.__globals__["record_batch_event"] = crash
sys.exit(main())
""", str(HERE / "wave"), "train-step", "A", "--attempt", "two", "--regate",
             "--state-file", str(self.batch_state)],
            cwd=self.root, env=self.env | {"WAVE_MAX_LOAD": "10000", "TEST_GATE_START": "2026-11-19T10:00:00Z"},
            text=True, capture_output=True, timeout=15)
        self.assertEqual(interrupted.returncode, 9, interrupted.stderr)
        row = json.loads(self.batch_state.read_text())["order"][0]
        attempt = row["train"]["two"]
        self.assertEqual((attempt["outcome"], attempt["pendingFailure"]["head"]), ("wake", HEAD))
        self.assertEqual((row["status"], row["gate_result"]["result"]), ("review", "PASS"))
        self.assertNotEqual(row.get("next_action"), "Merge the approved PR")
        result, row = self.run_train("two")
        self.assertEqual((result.returncode, result.stdout), (0, ""), result.stderr)
        self.assertEqual((row["status"], row["gate_result"]["result"]), ("gate-failed", "FAIL"))
        self.assertIsNone(row["train"]["two"]["pendingFailure"])
        self.assertNotEqual(row.get("next_action"), "Merge the approved PR")
        self.assertEqual(self.run_train("two")[0].stdout, "")
        self.assertEqual(self.calls().count("scripts/gate.sh "), 2)
        self.assert_no_push()

    def test_train_merge_check_refusal_on_ready_bundle_clears_merge_next_action(self):
        self.train_fixture()
        result, row = self.run_train(TEST_GREEN="1")
        self.assertEqual((result.returncode, row["status"], row["next_action"]),
                         (0, "ready", "Merge the approved PR"), result.stderr)
        self.assertEqual(row["train"]["one"]["outcome"], "merge-queued")
        result, row = self.run_train("two", TEST_GREEN="1", TEST_NO_REVIEW="1")
        self.assertEqual(result.returncode, 1, result.stderr)
        wake = json.loads(result.stdout)
        self.assertEqual((wake["type"], wake["head"]), ("merge-check", HEAD))
        self.assertEqual(row["train"]["two"]["outcome"], "wake")
        self.assertEqual((row["status"], row["gate_result"]["result"]), ("review", "PASS"))
        self.assertEqual(row["next_action"], "Resolve the merge-check refusal")
        self.assertNotEqual(json.loads(self.batch_state.read_text())["next"], "Merge the approved PR")
        replay, row = self.run_train("two", TEST_GREEN="1", TEST_NO_REVIEW="1")
        self.assertEqual((replay.returncode, replay.stdout), (0, ""), replay.stderr)
        self.assertEqual((row["status"], row["next_action"]), ("review", "Resolve the merge-check refusal"))
        manual_ready = self.run_wave("state", "ready", "A", "--head", HEAD, "--state-file", str(self.batch_state))
        self.assertEqual(manual_ready.returncode, 1)
        self.assertIn("merge-queued", manual_ready.stderr)
        state = json.loads(self.batch_state.read_text())
        row = state["order"][0]
        self.assertEqual((row["status"], row["next_action"]), ("review", "Resolve the merge-check refusal"))
        self.assertNotEqual(state.get("next"), "Merge the approved PR")
        result, row = self.run_train("three", TEST_GREEN="1")
        self.assertEqual((result.returncode, result.stdout), (0, ""), result.stderr)
        self.assertEqual((row["status"], row["next_action"], row["train"]["three"]["outcome"]),
                         ("ready", "Merge the approved PR", "merge-queued"))
        self.assertEqual(json.loads(self.batch_state.read_text())["next"], "Merge the approved PR")
        self.assertEqual(self.calls().count("scripts/gate.sh "), 1)
        self.assert_no_push()

    def test_train_replaying_older_interrupted_attempt_does_not_overwrite_newer_result(self):
        self.train_fixture()
        result, row = self.run_train(TEST_GREEN="1")
        self.assertEqual((result.returncode, row["status"]), (0, "ready"), result.stderr)
        interrupted = subprocess.run(
            [sys.executable, "-I", "-c", """
import runpy, sys
sys.argv = sys.argv[1:]
main = runpy.run_path(sys.argv[0])["main"]
record = main.__globals__["record_batch_event"]
def crash(path, event, **options):
    if event["type"] == "gate-fail":
        raise SystemExit(9)
    return record(path, event, **options)
main.__globals__["record_batch_event"] = crash
sys.exit(main())
""", str(HERE / "wave"), "train-step", "A", "--attempt", "two", "--regate",
             "--state-file", str(self.batch_state)],
            cwd=self.root, env=self.env | {"WAVE_MAX_LOAD": "10000", "TEST_GATE_START": "2026-11-19T10:00:00Z"},
            text=True, capture_output=True, timeout=15)
        self.assertEqual(interrupted.returncode, 9, interrupted.stderr)
        result, row = self.run_train("three", "--regate", TEST_GREEN="1")
        self.assertEqual((result.returncode, result.stdout), (0, ""), result.stderr)
        self.assertEqual((row["status"], row["gate_result"]["result"], row["train"]["three"]["outcome"]),
                         ("ready", "PASS", "merge-queued"))
        replay, row = self.run_train("two")
        self.assertEqual((replay.returncode, replay.stdout), (0, ""), replay.stderr)
        self.assertEqual((row["status"], row["gate_result"]["result"], row["next_action"]),
                         ("ready", "PASS", "Merge the approved PR"))
        self.assertEqual(row["train"]["three"]["outcome"], "merge-queued")
        self.assertEqual(self.calls().count("scripts/gate.sh "), 3)
        self.assert_no_push()

    def test_train_interrupted_retry_clears_merge_action_and_ready_saves_merge_queued_atomically(self):
        self.train_fixture()
        result, row = self.run_train(TEST_GREEN="1")
        self.assertEqual((result.returncode, row["status"], row["next_action"]),
                         (0, "ready", "Merge the approved PR"), result.stderr)
        interrupted = subprocess.run(
            [sys.executable, "-I", "-c", """
import runpy, sys
sys.argv = sys.argv[1:]
main = runpy.run_path(sys.argv[0])["main"]
def crash(*args, **kwargs):
    raise SystemExit(9)
main.__globals__["load_pr"] = crash
sys.exit(main())
""", str(HERE / "wave"), "train-step", "A", "--attempt", "two",
             "--state-file", str(self.batch_state)],
            cwd=self.root, env=self.env | {"WAVE_MAX_LOAD": "10000", "TEST_GREEN": "1"},
            text=True, capture_output=True, timeout=15)
        self.assertEqual(interrupted.returncode, 9, interrupted.stderr)
        state = json.loads(self.batch_state.read_text())
        row = state["order"][0]
        self.assertNotIn("outcome", row["train"]["two"])
        self.assertEqual((row["status"], row["gate_result"]["result"]), ("review", "PASS"))
        self.assertNotEqual(row.get("next_action"), "Merge the approved PR")
        self.assertNotEqual(state.get("next"), "Merge the approved PR")
        # Resuming attempt two saves ready and merge-queued in the same checkpoint.
        observed = subprocess.run(
            [sys.executable, "-I", "-c", """
import json, runpy, sys
sys.argv = sys.argv[1:]
main = runpy.run_path(sys.argv[0])["main"]
save = main.__globals__["save_batch"]
ready_outcomes = []
def spy(path, state):
    row = state["order"][0]
    if row.get("status") == "ready" or row.get("next_action") == "Merge the approved PR":
        ready_outcomes.append(row.get("train", {}).get("two", {}).get("outcome"))
    return save(path, state)
main.__globals__["save_batch"] = spy
code = main()
print(json.dumps(ready_outcomes))
sys.exit(code)
""", str(HERE / "wave"), "train-step", "A", "--attempt", "two",
             "--state-file", str(self.batch_state)],
            cwd=self.root, env=self.env | {"WAVE_MAX_LOAD": "10000", "TEST_GREEN": "1"},
            text=True, capture_output=True, timeout=15)
        self.assertEqual(observed.returncode, 0, observed.stderr)
        self.assertEqual(json.loads(observed.stdout), ["merge-queued"])
        state = json.loads(self.batch_state.read_text())
        row = state["order"][0]
        self.assertEqual((row["status"], row["next_action"], row["train"]["two"]["outcome"]),
                         ("ready", "Merge the approved PR", "merge-queued"))
        self.assertEqual(state["next"], "Merge the approved PR")
        self.assertEqual(self.calls().count("scripts/gate.sh "), 1)
        self.assert_no_push()

    def test_train_does_not_republish_over_a_newer_gate_status(self):
        self.train_fixture(rebases=True)
        statuses = json.dumps([{"id": 3, "context": "scopesigma/gate", "state": "failure",
                                "created_at": "2026-11-19T10:01:00Z", "description": "full FAIL"}])
        result, row = self.run_train(TEST_GREEN="1", TEST_GATE_STATUSES=statuses)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("prevents replay", json.loads(result.stdout)["error"])
        self.assertEqual((row["status"], row["head"]), ("draft-pr", SOURCE))
        self.assertEqual(row["train"]["one"]["publishedHead"], HEAD)
        self.assertNotIn("scripts/gate-status.sh from-record", self.calls())
        result, row = self.run_train("two", TEST_GREEN="1", TEST_GATE_STATUSES=statuses)
        self.assertIn("prevents replay", json.loads(result.stdout)["error"])
        self.assertEqual(self.calls().count("scripts/gate.sh "), 1)
        result, row = self.run_train("three", "--regate", TEST_GREEN="1", TEST_GATE_STATUSES=statuses,
                                     TEST_GATE_START="2026-11-19T10:02:00Z")
        self.assertEqual((result.returncode, result.stdout), (0, ""), result.stderr)
        self.assertEqual((row["status"], row["head"]), ("ready", HEAD))
        self.assertEqual(self.calls().count("scripts/gate.sh "), 2)
        self.assertEqual(self.calls().count("push --force-with-lease="), 1)

    def test_train_refuses_remote_branch_move_after_gate(self):
        self.train_fixture(rebases=True)
        result, row = self.run_train(TEST_GREEN="1", TEST_REMOTE_MOVED="1")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(json.loads(result.stdout)["type"], "merge-check")
        self.assertEqual(row["head"], SOURCE)
        self.assert_no_push()
        self.assertNotIn("scripts/gate-status.sh from-record", self.calls())

    def test_train_wake_bounds_both_diagnostic_lists_and_keeps_valid_json(self):
        wake = runpy.run_path(str(HERE / "wave"))["train_wake"]
        names = ["🧪" * 500] * 30
        details, output = wake("A" * 64, "A" * 64, "gate-fail", 12, HEAD, names, names, names[0])
        self.assertLessEqual(len(output + "\n"), 1000)
        self.assertEqual(json.loads(output), details)
        self.assertTrue(details["failingCommands"])
        self.assertTrue(details["failingTests"])

    def test_merge_check_never_pushes_and_reports_gate_failure_first(self):
        self.merge_fixture()
        result = self.run_wave("merge-check", "12", TEST_GATE_STATE="failure", TEST_PROTECTED="README.md")
        self.assertEqual(result.returncode, 1)
        self.assertIn("scopesigma/gate", result.stderr)
        self.assert_no_push()
        result = self.run_wave("merge-check", "12")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(HEAD, result.stdout)
        self.assert_no_push()

    def check_handoff(self, content, *warnings, previous=None, **env):
        (self.root / "handoff").write_text(content + "\n", encoding="utf-8")
        if previous is not None:
            (self.root / "base-handoff").write_text(previous + "\n", encoding="utf-8")
        result = self.run_wave("merge-check", "12", TEST_PATH=HANDOFF if previous is not None else "",
                               TEST_SOURCE_ANCESTRY="1", **env)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, f"PASS {HEAD}\n")
        self.assertEqual(result.stderr.splitlines(), list(warnings))
        self.assert_no_push()

    def test_merge_warns_once_per_stale_next_free_number(self):
        self.merge_fixture()
        self.check_handoff(
            f"{HANDOFF_HEADER}\nNext free: migration `0024`, D-173, ADR-092",
            "WARN: handoff next-free decision D-173 should be D-175",
            "WARN: handoff next-free ADR ADR-092 should be ADR-094",
            "WARN: handoff next-free migration 0024 should be 0026",
        )

    def test_merge_warns_when_handoff_header_predates_head_commit_even_if_number_check_fails(self):
        self.merge_fixture()
        self.check_handoff(
            f"{HANDOFF_HEADER.replace('2026-11-18', '2026-11-17')}\n{NEXT_FREE}",
            "WARN: handoff staleness check could not finish (git show "
            f"{HEAD}:docs/02_DECISION_REGISTER.md failed (exit 1))",
            "WARN: handoff header date 2026-11-17 is older than PR head commit date 2026-11-18",
            TEST_NUMBER_FAILURE="1",
        )

    def test_merge_checks_edited_handoff_citations_even_if_header_date_is_invalid(self):
        self.merge_fixture()
        previous = (
            f"{HANDOFF_HEADER}\n{NEXT_FREE}\n\n- Reviewed `{SOURCE}`.\n"
            f"  Old record.\n  Also used `{SOURCE}`.\n\n- Untouched `{MOVED[:8]}`.\n"
            f"  Rebase mapping: `{SOURCE}` -> `{BASE}`."
        )
        self.check_handoff(
            previous.replace("Old record.", "Updated record.").replace("2026-11-18", "2026-11-32"),
            "WARN: handoff staleness check could not finish (invalid handoff header date 2026-11-32)",
            f"WARN: handoff SHA {SOURCE} is not an ancestor of PR head",
            previous=previous,
        )

    def test_merge_matches_rebases_by_commit_identity_and_checks_the_replacement(self):
        self.merge_fixture()
        entry = (
            f"- Reviewed `{SOURCE[:8]}` and `{MOVED}`.\n"
            f"  Rebase mapping: `{SOURCE}` → `{BASE}`\n"
            f"  Rebase mapping: `{MOVED[:8]}` -> `{MISSING_REPLACEMENT}`"
        )
        self.check_handoff(
            f"{HANDOFF_HEADER}\n{NEXT_FREE}\n\n{entry}",
            f"WARN: handoff SHA {MISSING_REPLACEMENT} is not an ancestor of PR head",
            previous=f"{HANDOFF_HEADER}\n{NEXT_FREE}",
        )

    def test_merge_passes_clean_handoff_without_warning(self):
        self.merge_fixture()
        next_free = NEXT_FREE.replace("D-174 / ADR-093", "history (earlier notes), D-174 / ADR-093")
        entry = (
            f"- Reviewed `{BASE[:8]}`.\n\n**Live revision:** `{SOURCE}`\n"
            f"**Live revision**: `{MOVED}`\nLive: `{SOURCE[:8]}`\n__Live revision__ : `{MOVED}`\n**Live revision** : `{SOURCE}`"
        )
        self.check_handoff(
            f"{HANDOFF_HEADER}\n{next_free}; reserved and unused numbers are in the register\n\n{entry}",
            previous=f"{HANDOFF_HEADER}\n{NEXT_FREE}",
        )

    def test_merge_warns_once_when_next_free_is_missing_or_unparseable(self):
        self.merge_fixture()
        for line in (
            "",
            "Next free: migration 0026, D-??, ADR-094 (history (notes) D-175)",
            "Next free: migration 0026, D-175 or D-176, ADR-094",
        ):
            with self.subTest(line=line):
                self.check_handoff(f"{HANDOFF_HEADER}\n{line}",
                                   "WARN: handoff next-free line not parseable")

    def test_merge_keeps_pass_when_stderr_cannot_accept_handoff_warnings(self):
        self.merge_fixture()
        invalid_header = HANDOFF_HEADER.replace("2026-11-18", "2026-11-32")
        for redirect in ('exec "$@" 2>/dev/full', 'exec "$@" 2>&-'):
            with self.subTest(redirect=redirect):
                self.check_handoff(f"{invalid_header}\n", stderr_redirect=redirect)

    def test_records_render_delivery_and_exact_review(self):
        record = {
            "date": "2026-11-18", "title": "Wave trial", "ticket": 384,
            "branch": "task/384-wave", "base": BASE, "heads": {"reviewed": HEAD},
            "reviewers": [{"name": "Sol", "role": "Pre-filter", "model": "gpt-6.2-sol", "effort": "high"}],
            "findings": [{"id": "S1", "reviewer": "Sol", "label": "FOLD", "reason": "A | B"}],
            "gates": [{"head": HEAD, "tier": "full", "result": "PASS", "evidenceDir": "reports/private/gate/example"}],
            "mergeApproved": True,
        }
        (self.root / "record.json").write_text(json.dumps(record))
        review = self.run_wave("records", "record.json", "--format", "review")
        self.assertEqual(review.returncode, 0, review.stderr)
        self.assertIn(f"Reviewed head: `{HEAD}`", review.stdout)
        self.assertIn("Merge verdict: APPROVED", review.stdout)
        self.assertIn("| S1 | Sol | FOLD | A \\| B |", review.stdout)
        delivery = self.run_wave("records", "record.json", "--format", "delivery")
        self.assertEqual(delivery.returncode, 0, delivery.stderr)
        self.assertIn("## 2026-11-18 · #384 Wave trial", delivery.stdout)
        self.assertIn("gpt-6.2-sol", delivery.stdout)
        self.assertIn("reports/private/gate/example", delivery.stdout)
        both = self.run_wave("records", "record.json")
        self.assertEqual(both.returncode, 0, both.stderr)
        self.assertEqual(both.stdout, delivery.stdout + "\n" + review.stdout)
        self.assertFalse((self.root / "logs").exists())
        record["findings"][0]["label"] = "NOPE"
        (self.root / "record.json").write_text(json.dumps(record))
        invalid = self.run_wave("records", "record.json")
        self.assertEqual(invalid.returncode, 1)
        self.assertEqual(invalid.stdout, "")

    def prstats_input(self):
        return {
            "pr": 524, "ticket": 521, "size": "S", "branch": "task/521-example",
            "base": BASE, "head": HEAD, "outcome": "merged", "deployed": False, "rules_sha": SOURCE,
            "t": {"opened": "2026-10-31T21:04:20Z", "first_review_start": None,
                  "last_review_end": None, "merged_or_closed": "2026-11-01T00:04:20Z", "worker_seconds": None},
            "change": {"gate_tier": "full", "files": 2, "added": 41, "removed": 0,
                       "migration": False, "decision": False, "touched_areas": ["tooling"]},
            "worker": {"model_requested": "gpt-6.2-sol", "model_effective": None,
                       "effort_requested": "high", "effort_effective": None,
                       "speed_requested": None, "speed_effective": None, "harness": "Codex",
                       "harness_version": None, "seconds": None},
            "reviews": None, "triage": {"fix": None, "defer": None, "not_relevant": None,
                                       "disputed": None, "fix_rounds": None, "rechecks": None},
            "corrections": [], "gates": [], "env": {"node": None, "pnpm": None, "docker": None,
                                                  "os": None, "tools": {"wave": None}, "skills": None},
            "incidents": [],
        }

    def write_prstats(self, record, *flags):
        (self.root / "prstats.json").write_text(json.dumps(record), encoding="utf-8")
        return self.run_wave("records", "prstats.json", "--format", "prstats", *flags)

    def test_records_appends_stats_in_the_utc_close_month(self):
        record = self.prstats_input()
        result = self.write_prstats(record)
        self.assertEqual(result.returncode, 0, result.stderr)
        stats = self.root / "logs/prstats/2026-11.jsonl"
        first = stats.read_bytes()
        self.assertTrue(first.endswith(b"\n"))
        self.assertEqual(json.loads(first), record | {"schema": 1, "rev": 1})

        record.update(pr=525, outcome="closed-unmerged", deployed=None)
        result = self.write_prstats(record)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(stats.read_bytes().splitlines(keepends=True)[0], first)
        self.assertEqual(json.loads(stats.read_bytes().splitlines()[1]), record | {"schema": 1, "rev": 1})

    def test_records_appends_explicit_corrections_across_close_months(self):
        record = self.prstats_input()
        result = self.write_prstats(record, "--correct")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("no existing statistics", result.stderr)

        result = self.write_prstats(record)
        self.assertEqual(result.returncode, 0, result.stderr)
        november = self.root / "logs/prstats/2026-11.jsonl"
        december = self.root / "logs/prstats/2026-12.jsonl"
        initial = november.read_bytes()
        record["t"]["merged_or_closed"] = "2026-12-01T00:04:20+00:00"
        record["corrections"] = [{"tag": "stale-records", "source": "merge_check", "finding_ids": ["F1"]}]
        result = self.write_prstats(record)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("--correct", result.stderr)
        self.assertFalse(december.exists())

        result = self.write_prstats(record, "--correct")
        self.assertEqual(result.returncode, 0, result.stderr)
        corrected = december.read_bytes()
        self.assertEqual(json.loads(corrected), record | {"schema": 1, "rev": 2})
        result = self.write_prstats(record, "--correct")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(december.read_bytes(), corrected)

        record["t"]["merged_or_closed"] = "2026-11-01T00:04:20Z"
        result = self.write_prstats(record, "--correct")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(november.read_bytes().splitlines(keepends=True)[0], initial)
        self.assertEqual(json.loads(november.read_bytes().splitlines()[1]), record | {"schema": 1, "rev": 3})

    def test_records_validates_nested_stats_before_appending(self):
        record = self.prstats_input()
        record["reviews"] = [{
            "role": "merge-review", "model_requested": "requested-model", "model_effective": "effective-model",
            "effort_requested": None, "effort_effective": "medium", "speed_requested": None,
            "speed_effective": None, "base": BASE, "head": HEAD, "seconds": 610,
            "findings": {"blocker": 0, "major": 1, "minor": 0, "nit": None}, "verdict": "APPROVED",
        }]
        record["corrections"] = [{"tag": "other", "source": "reviewer", "finding_ids": ["F1"]}]
        record["gates"] = [{
            "head": HEAD, "tier": "full", "host": "production-host", "result": "PASS", "seconds": 117,
            "shards": None, "flaky_retries": 0, "baseline_failure": False,
            "evidence": "reports/private/gate/example",
        }]
        record["incidents"] = [{"kind": "usage-limit", "note": None}]
        result = self.write_prstats(record)
        self.assertEqual(result.returncode, 0, result.stderr)
        stats = self.root / "logs/prstats/2026-11.jsonl"
        initial = stats.read_bytes()
        self.assertEqual(json.loads(initial), record | {"schema": 1, "rev": 1})

        for path, invalid, error in (
            (("corrections", 0, "tag"), "made-up", "stats.corrections[0].tag"),
            (("corrections", 0, "source"), "account-name", "stats.corrections[0].source"),
            (("t", "merged_or_closed"), "2026-11-31T00:04:20Z", "stats.t.merged_or_closed"),
            (("t", "opened"), "2026-10-31T21:04:20-05:00", "stats.t.opened"),
            (("reviews", 0, "seconds"), 6.5, "stats.reviews[0].seconds"),
            (("triage", "fix"), True, "stats.triage.fix"),
            (("gates", 0, "evidence"), "../private/gate", "stats.gates[0].evidence"),
            (("gates", 0, "host"), "private.example.org", "stats.gates[0].host"),
            (("schema",), 2, "stats.schema"),
            (("rev",), 7, "assigned by wave"),
        ):
            with self.subTest(path=path, invalid=invalid):
                changed = json.loads(initial)
                del changed["rev"]
                prop = changed
                for key in path[:-1]:
                    prop = prop[key]
                prop[path[-1]] = invalid
                result = self.write_prstats(changed, "--correct")
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertIn(error, result.stderr)
                self.assertEqual(stats.read_bytes(), initial)

    def test_records_serializes_corrections_in_one_checkout(self):
        record = self.prstats_input()
        result = self.write_prstats(record)
        self.assertEqual(result.returncode, 0, result.stderr)
        for count in (1, 2):
            (self.root / f"correction-{count}.json").write_text(
                json.dumps(record | {"change": record["change"] | {"files": count * 10}}), encoding="utf-8"
            )
        with ThreadPoolExecutor(max_workers=2) as pool:
            writes = [pool.submit(self.run_wave, "records", f"correction-{count}.json",
                                  "--format", "prstats", "--correct") for count in (1, 2)]
            for write in writes:
                result = write.result()
                self.assertEqual(result.returncode, 0, result.stderr)
        stats = self.root / "logs/prstats/2026-11.jsonl"
        rows = [json.loads(line) for line in stats.read_text(encoding="utf-8").splitlines()]
        self.assertEqual([row["rev"] for row in rows], [1, 2, 3])
        self.assertEqual({row["change"]["files"] for row in rows}, {2, 10, 20})

    def test_records_refuses_to_append_after_an_incomplete_row(self):
        record = self.prstats_input()
        result = self.write_prstats(record)
        self.assertEqual(result.returncode, 0, result.stderr)
        stats = self.root / "logs/prstats/2026-11.jsonl"
        partial = stats.read_bytes().rstrip(b"\n")
        stats.write_bytes(partial)
        result = self.write_prstats(record | {"pr": 525})
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("2026-11.jsonl:1: incomplete stats line", result.stderr)
        self.assertEqual(stats.read_bytes(), partial)

    def test_triage_merges_overlapping_ranges_and_keeps_adjacent_findings_separate(self):
        findings = [
            ("O1", "MAJOR", "script.py:12-15", "Broken | lock", "Opus"),
            ("S1", "BLOCKER", "script.py:10-12", "Race", "Sol"),
            ("S2", "LOW", "script.py:16", "Spelling", "Sol"),
            ("O2", "LOW", "other.py:12", "Spacing", "Opus"),
            ("S3", "MAJOR", "script.py:15", "Broken | lock", "Sol"),
        ]
        (self.root / "findings.json").write_text(json.dumps([
            dict(zip(("id", "severity", "file:line", "summary", "reviewer"), finding))
            for finding in findings
        ]))
        result = self.run_wave("triage-table", "findings.json")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("| script.py:10-15 | S1, O1, S3 | BLOCKER, MAJOR | Sol, Opus | Race / Broken \\| lock | S1: ___ / O1: ___ / S3: ___ | S1: ___ / O1: ___ / S3: ___ |", result.stdout)
        self.assertIn("| script.py:16 | S2 |", result.stdout)
        self.assertIn("| other.py:12 | O2 |", result.stdout)
        self.assertEqual(len(result.stdout.splitlines()), 5)

    def test_merge_protected_paths_require_ticket_permission(self):
        self.merge_fixture()
        result = self.run_wave("merge-check", "12", TEST_PROTECTED="docs/releases/report.md")
        self.assertEqual(result.returncode, 1)
        self.assertIn("protected path docs/releases/report.md", result.stderr)
        result = self.run_wave("merge-check", "12", TEST_PROTECTED="README.md")
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_merge_refuses_number_collisions_and_missing_review(self):
        self.merge_fixture()
        for changes, message in [
            ({"TEST_NEW_PATH": "docs/adr/ADR-093-new.md",
              "TEST_MAIN_PATH": "docs/adr/ADR-093-old.md"}, "ADR-093"),
            ({"TEST_NEW_PATH": "drizzle/0025_new.sql",
              "TEST_MAIN_PATH": "drizzle/0025_old.sql"}, "0025"),
            ({"TEST_PROTECTED": "docs/02_DECISION_REGISTER.md",
              "TEST_DECISIONS": "| D-174 | new |\\n| D-174 | previous |"}, "duplicate decision number: D-174"),
            ({"TEST_PATH": "drizzle/0025_existing.sql",
              "TEST_MAIN_PATH": "drizzle/0025_existing.sql"}, "existing migration file changed or deleted: 0025"),
            ({"TEST_DELETED_PATH": "drizzle/0025_existing.sql",
              "TEST_MAIN_PATH": "drizzle/0025_existing.sql"}, "existing migration file changed or deleted: 0025"),
            ({"TEST_DELETED_PATH": "drizzle/meta/0025_snapshot.json",
              "TEST_MAIN_PATH": "drizzle/meta/0025_snapshot.json"}, "migrations are immutable"),
            ({"TEST_PROTECTED": "docs/02_DECISION_REGISTER.md",
              "TEST_DECISIONS": "| D-175 | new |"}, "existing decision IDs were removed"),
            ({"TEST_PATH": "docs/02_DECISION_REGISTER.md",
              "TEST_DECISIONS": "| D-174 | overwritten |"}, "D-174"),
            ({"TEST_NO_REVIEW": "1"}, "review record comment missing"),
            ({"TEST_ANCESTRY": "1"}, "not a fast-forward"),
        ]:
            with self.subTest(changes=changes):
                result = self.run_wave("merge-check", "12", **changes)
                self.assertEqual(result.returncode, 1)
                self.assertIn(message, result.stderr)

    def test_merge_allows_amending_an_existing_adr(self):
        self.merge_fixture()
        result = self.run_wave("merge-check", "12", TEST_PATH="docs/adr/ADR-093-existing.md",
                               TEST_MAIN_PATH="docs/adr/ADR-093-existing.md")
        self.assertNotIn("renumber required", result.stderr)
        self.assertNotIn("ADR-093", result.stderr)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_merge_refuses_unresolved_thread(self):
        self.merge_fixture()
        graphql = {"data": {"repository": {"pullRequest": {
            "reviewThreads": {"nodes": [{"id": "thread1", "isResolved": False}]},
        }}}}
        result = self.run_wave("merge-check", "12", TEST_GRAPHQL=json.dumps(graphql))
        self.assertEqual(result.returncode, 1)
        self.assertIn("unresolved review thread thread1", result.stderr)

    def test_merge_rechecks_pinned_head_and_pushes_only_fast_forward_under_ship_lock(self):
        self.merge_fixture()
        result = self.run_wave("merge-check", "12", "--push", "--sha", BASE, TEST_BRANCH="main")
        self.assertEqual(result.returncode, 1)
        self.assertIn("differs from reviewed", result.stderr)
        self.assert_no_push()
        (self.root / "calls").unlink()
        result = self.run_wave("merge-check", "12", "--push", "--sha", HEAD, TEST_BRANCH="main",
                               TEST_LOCAL_MAIN="c" * 40)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(f"MERGED {HEAD}", result.stdout)
        calls = self.calls()
        self.assertEqual(calls.count("git rev-parse --verify refs/remotes/origin/main"), 2)
        expected = ["bin/flock -w 7200", "git fetch origin", f"git merge --ff-only {BASE}",
                    f"git merge --ff-only {HEAD}", f"push origin {HEAD}:refs/heads/main",
                    f"git push --force-with-lease=refs/heads/task/384-wave:{HEAD} origin --delete refs/heads/task/384-wave"]
        for call in expected:
            self.assertIn(call, calls)
        self.assertEqual(sorted(expected, key=calls.index), expected)

    def test_push_retries_until_github_marks_pr_merged(self):
        self.merge_fixture()
        result = self.run_wave("merge-check", "12", "--push", "--sha", HEAD, fake_clock=True,
                               TEST_BRANCH="main", TEST_DELAY_MERGED="1")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(f"MERGED {HEAD}", result.stdout)
        post_push = self.calls().split(f"push origin {HEAD}:refs/heads/main", 1)[1]
        self.assertEqual(post_push.count("bin/gh api repos/example/repo/pulls/12\n"), 2)
        self.assertIn(" origin --delete refs/heads/task/384-wave", post_push)

    def test_push_stops_if_pr_never_becomes_merged(self):
        self.merge_fixture()
        result = self.run_wave("merge-check", "12", "--push", "--sha", HEAD, fake_clock=True,
                               TEST_BRANCH="main", TEST_NEVER_MERGED="1")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("PR #12 is not marked merged after push", result.stderr)
        waited = self.root / "merge-wait-seconds"
        self.assertTrue(waited.is_file(), "merge check failed without waiting")
        self.assertEqual(float(waited.read_text()), 30)
        self.assertNotIn(" origin --delete ", self.calls())

    def test_push_accepts_branch_deleted_after_remote_branch_lookup(self):
        self.merge_fixture()
        result = self.run_wave("merge-check", "12", "--push", "--sha", HEAD, TEST_BRANCH="main",
                               TEST_DELETE_ERROR="remote ref does not exist")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(f"MERGED {HEAD}", result.stdout)
        self.assertIn(" origin --delete refs/heads/task/384-wave", self.calls())

    def test_push_leaves_same_named_tag_when_branch_disappears_during_delete(self):
        self.merge_fixture()
        tag = self.root / "same-named-tag"
        tag.touch()
        result = self.run_wave("merge-check", "12", "--push", "--sha", HEAD, TEST_BRANCH="main")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(f"MERGED {HEAD}", result.stdout)
        self.assertTrue(tag.is_file(), "the short delete selected the same-named tag")
        self.assertIn(" origin --delete refs/heads/task/384-wave", self.calls())

    def test_push_refuses_other_branch_delete_errors(self):
        self.merge_fixture()
        result = self.run_wave("merge-check", "12", "--push", "--sha", HEAD, TEST_BRANCH="main",
                               TEST_DELETE_ERROR="stale info")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("stale info", result.stderr)
        self.assertNotIn("MERGED", result.stdout)

    def test_push_refuses_hook_rejection_even_if_branch_disappears(self):
        self.merge_fixture()
        result = self.run_wave("merge-check", "12", "--push", "--sha", HEAD, TEST_BRANCH="main",
                               TEST_DELETE_ERROR="[remote rejected] (pre-receive hook declined)",
                               TEST_DELETE_GONE="1")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("pre-receive hook declined", result.stderr)
        self.assertNotIn("MERGED", result.stdout)

    def test_push_does_not_delete_if_main_differs_from_pinned_sha(self):
        self.merge_fixture()
        result = self.run_wave("merge-check", "12", "--push", "--sha", HEAD, TEST_BRANCH="main",
                               TEST_POST_PUSH_MAIN=MOVED, TEST_DELETE_ERROR="remote ref does not exist")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn(f"origin/main does not match {HEAD} after push", result.stderr)
        self.assertNotIn(" origin --delete ", self.calls())

    def test_merge_requires_a_recognized_pass_at_the_classified_tier(self):
        self.merge_fixture()
        for description, tier, path in [
            ("none: records/docs only", "full", "src/runtime.ts"),
            ("none: records/docs only", "change", "src/app/styles/example.css"),
            ("none: records/docs only · evidence", "full", "src/runtime.ts"),
            ("fast PASS · evidence", "change", "src/app/styles/example.css"),
            ("unrecognized successful status", "none", "docs/guide.md"),
        ]:
            with self.subTest(description=description, tier=tier):
                result = self.run_wave("merge-check", "12", TEST_GATE_DESCRIPTION=description,
                                       TEST_PATH=path)
                self.assertEqual(result.returncode, 1)
                self.assertIn("recognized pass" if tier == "none" else "full PASS", result.stderr)
        for description in ("none: records/docs only", "none: records/docs only · evidence"):
            with self.subTest(description=description):
                result = self.run_wave("merge-check", "12", TEST_GATE_DESCRIPTION=description,
                                       TEST_PATH="docs/guide.md")
                self.assertEqual(result.returncode, 0, result.stderr)
        calls = self.calls()
        self.assertIn(f"git diff --name-only --no-renames -z {BASE} {HEAD}", calls)
        self.assertIn(f"git show {BASE}:config/gate/gate-map.json", calls)
        self.assertIn(f"git show {BASE}:src/verification/gate-tier.ts", calls)
        self.assertIn("bin/node", calls)

    def test_merge_loads_javascript_classifier_from_pinned_main(self):
        self.merge_fixture()
        result = self.run_wave("merge-check", "12", TEST_PATH="docs/guide.md",
                               TEST_GATE_DESCRIPTION="full PASS · evidence", TEST_JS_CLASSIFIER="1")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(f"git show {BASE}:src/verification/gate-classification.mjs", self.calls())
        self.assertNotIn(f"git show {BASE}:src/verification/gate-tier.ts", self.calls())

    def test_merge_refuses_change_pass_for_release_tags_and_explicit_full(self):
        self.merge_fixture()
        env = {"TEST_PATH": "src/app/styles/example.css", "TEST_GATE_DESCRIPTION": change_pass(BASE)}
        ordinary = self.run_wave("merge-check", "12", **env)
        self.assertEqual(ordinary.returncode, 0, ordinary.stderr)
        for flags, tag in [((), "v1.0.0"), ((), "v1.0.0-rc.1"), (("--full",), "")]:
            with self.subTest(flags=flags, tag=tag):
                result = self.run_wave("merge-check", "12", *flags, TEST_TAG=tag, **env)
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertIn("full PASS", result.stderr)
        result = self.run_wave("merge-check", "12", "--full",
                               TEST_PATH="docs/guide.md", TEST_GATE_DESCRIPTION="full PASS (complete) · evidence")
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_merge_requires_complete_evidence_for_remote_release_and_rc_tags(self):
        self.merge_fixture()
        for refs in (f"{HEAD}\trefs/tags/v1.0.0\n",
                     f"{SOURCE}\trefs/tags/v1.0.0-rc.1\n{HEAD}\trefs/tags/v1.0.0-rc.1^{{}}\n"):
            result = self.run_wave("merge-check", "12", TEST_REMOTE_TAGS=refs,
                                   TEST_GATE_DESCRIPTION="full PASS (performance lane skipped) · evidence")
            self.assertEqual(result.returncode, 1)
            self.assertIn("complete full PASS", result.stderr)

    def test_merge_uses_latest_status_across_pages(self):
        self.merge_fixture()
        status = {"context": "scopesigma/gate", "state": "success", "description": "full PASS · evidence",
                  "created_at": "2026-11-18T10:00:00Z", "id": 1}
        failure = status | {"created_at": "2026-11-18T11:00:00Z", "state": "failure", "id": 2}
        pages = f"{json.dumps([status])}\n{json.dumps([failure])}"
        result = self.run_wave("merge-check", "12", TEST_GATE_STATUSES=pages)
        self.assertEqual(result.returncode, 1)
        self.assertIn("scopesigma/gate", result.stderr)
        self.assert_no_push()

    def test_push_refuses_moved_remote_main(self):
        self.merge_fixture()
        result = self.run_wave("merge-check", "12", "--push", "--sha", HEAD, TEST_BRANCH="main",
                               TEST_REMOTE_MAIN=MOVED)
        self.assertEqual(result.returncode, 1)
        self.assertIn("remote branch main no longer points at", result.stderr)
        self.assert_no_push()

    def test_push_refuses_superseded_gate(self):
        self.merge_fixture()
        result = self.run_wave("merge-check", "12", "--push", "--sha", HEAD, TEST_BRANCH="main",
                               TEST_GATE_CHANGED="1")
        self.assertEqual(result.returncode, 1)
        self.assertIn("gate status changed before push", result.stderr)
        self.assert_no_push()

    def test_push_refuses_superseded_carry_over_source(self):
        self.merge_fixture()
        result = self.run_wave("merge-check", "12", "--push", "--sha", HEAD, TEST_BRANCH="main",
                               TEST_SOURCE_SHA=SOURCE, TEST_SOURCE_CHANGED="1",
                               TEST_GATE_DESCRIPTION=f"carry-over {SOURCE[:12]} · full PASS · evidence")
        self.assertEqual(result.returncode, 1)
        self.assertIn("gate status changed before push", result.stderr)
        self.assert_no_push()

    def test_push_refuses_head_changed_after_final_status_read(self):
        self.merge_fixture()
        result = self.run_wave("merge-check", "12", "--push", "--sha", HEAD, TEST_BRANCH="main",
                               TEST_HEAD_MOVED="1")
        self.assertEqual(result.returncode, 1)
        self.assertIn("PR changed before push", result.stderr)
        self.assert_no_push()

    def test_merge_checks_latest_decisive_review_per_reviewer(self):
        self.merge_fixture()
        approved = {"user": {"login": "reviewer"}, "state": "APPROVED",
                    "submitted_at": "2026-11-18T10:00:00Z", "id": 1}
        for state in ["CHANGES_REQUESTED", "DISMISSED"]:
            with self.subTest(state=state):
                latest = approved | {"state": state, "submitted_at": "2026-11-18T11:00:00Z", "id": 2}
                other = approved | {"user": {"login": "other"}, "id": 3}
                comment = approved | {"state": "COMMENTED", "submitted_at": "2026-11-18T12:00:00Z", "id": 5}
                reviews = json.dumps([latest, approved, other, comment])
                result = self.run_wave("merge-check", "12", TEST_REVIEWS=reviews)
                self.assertEqual(result.returncode, 1)
                self.assertIn(f"reviewer: {state}", result.stderr)
                later_approval = approved | {"submitted_at": "2026-11-18T12:00:00Z", "id": 4}
                result = self.run_wave("merge-check", "12", TEST_REVIEWS=json.dumps([latest, later_approval]))
                self.assertEqual(result.returncode, 0, result.stderr)

    def test_merge_verifies_carry_over_source_and_records_diff(self):
        self.merge_fixture()
        description = f"carry-over {SOURCE[:12]} · full PASS · reports/private/gate/run"
        env = {"TEST_GATE_DESCRIPTION": description}
        result = self.run_wave("merge-check", "12", **env)
        self.assertEqual(result.returncode, 1)
        self.assertIn("missing or ambiguous", result.stderr)
        env["TEST_SOURCE_SHA"] = SOURCE
        for overrides, message in [
            ({"TEST_SOURCE_ANCESTRY": "1"}, "not an ancestor"),
            ({"TEST_SOURCE_DESCRIPTION": "fast PASS · evidence"}, "direct full PASS"),
            ({"TEST_RECORD_DIFF": "src/index.ts"}, "Non-records path refuses carry-over: src/index.ts"),
        ]:
            with self.subTest(overrides=overrides):
                result = self.run_wave("merge-check", "12", **env, **overrides)
                self.assertEqual(result.returncode, 1)
                self.assertIn(message, result.stderr)
        result = self.run_wave("merge-check", "12", **env, TEST_RECORD_DIFF="logs/delivery/2026-11.md")
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_operating_policy_links_to_usage(self):
        policy = HERE.parents[2] / "docs/agents/operating-policy.md"
        self.assertIn("[scripts of #384](../../scripts/dev/wave/README.md)", policy.read_text())

    def test_batch_state_init_show_round_trip(self):
        result = self.run_wave("state", "init", "--batch", "trial", "--base", BASE)
        self.assertEqual(result.returncode, 0, result.stderr)
        path = self.root / "scopesigma-batch/trial/state.json"
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        shown = self.run_wave("state", "show", WAVE_STATE_FILE=str(path))
        self.assertEqual(shown.returncode, 0, shown.stderr)
        self.assertEqual(shown.stdout, path.read_text())
        self.assertEqual((json.loads(shown.stdout)["batch"], json.loads(shown.stdout)["base"]),
                         ("trial", BASE))
        retry = self.run_wave("state", "init", "--state-file", str(path), "--base", SOURCE)
        self.assertEqual(retry.returncode, 1)
        self.assertEqual(path.read_text(), shown.stdout)

    def test_batch_state_show_preserves_overnight_shape(self):
        path = self.root / "state.json"
        overnight = {
            "batch": "example-night", "base": BASE,
            "hosts": {"driver": "worker-slot", "overflow_allowed": False},
            "order": [{"id": "A", "tickets": [12, 13], "status": "MERGED main=abc",
                       "pr": 20, "head": HEAD, "kind": "bundle"}],
            "log": ["2026-01-01T02:00:00Z completed A"],
            "extra": {"next_steps": ["Review the remaining plan"]},
        }
        source = json.dumps(overnight, indent=1) + "\n\n"
        path.write_text(source)
        shown = self.run_wave("state", "show", "--state-file", str(path))
        self.assertEqual(shown.returncode, 0, shown.stderr)
        self.assertEqual(shown.stdout, source)
        self.assertEqual(path.read_text(), source)

    def test_batch_commands_keep_an_explicit_batch_across_midnight(self):
        self.assertEqual(self.run_wave("state", "init", "--base", BASE).returncode, 0)
        self.assertEqual(self.run_wave("state", "init", "--batch", "overnight", "--base", SOURCE).returncode, 0)
        event_file = self.root / "event.json"
        event_file.write_text("{}")
        for commands in (("state", "show"), ("state", "handoff"), ("state", "ready", "A", "--head", HEAD),
                         ("ingest", str(event_file))):
            with self.subTest(commands=commands):
                result = self.run_wave(*commands)
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn("select a batch", result.stderr)
        shown = self.run_wave("state", "show", "--batch", "overnight")
        self.assertEqual(shown.returncode, 0, shown.stderr)
        self.assertEqual(json.loads(shown.stdout)["base"], SOURCE)
        handoff = self.run_wave("state", "handoff", WAVE_BATCH="overnight")
        self.assertEqual(handoff.returncode, 0, handoff.stderr)
        self.assertIn("Batch `overnight`", handoff.stdout)


if __name__ == "__main__":
    unittest.main()
