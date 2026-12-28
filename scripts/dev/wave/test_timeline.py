from datetime import datetime
import json
import os
from pathlib import Path
import runpy
import subprocess
from tempfile import TemporaryDirectory
import unittest


WAVE = Path(__file__).resolve().with_name("wave")
wave = runpy.run_path(str(WAVE))
calculate_timeline = wave["calculate_timeline"]
timeline_label = wave["timeline_label"]


def time(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def reference_plan():
    return {
        "started_at": "2026-12-09T22:57:00Z",
        "timeline": {
            "title": "Tonight's batch timeline",
            "timezone": "Europe/Zurich",
            "start_at": "2026-12-09T23:00:00Z",
            "note": "The routine nightly check on the same machine runs around 01:30.",
        },
        "order": [
            {"id": "S", "label": "Small fixes", "worker": "Sol", "tickets": [1036, 1037], "est": "1–1.5 h"},
            {"id": "Q", "label": "Scope", "worker": "Neon", "tickets": [1038, 1039],
             "start_after": "75 min", "est": "75 min", "merge_after": 3, "merge": "45 min"},
            {"id": "P", "label": "Progress", "worker": "Opus", "tickets": [1041, 1042], "est": 2.25},
            {"id": "J", "label": "Jira export", "worker": "Opus", "tickets": [1040], "start_after": 1.25, "est": 2},
            {"id": "B", "label": "Billing packages", "worker": "Opus", "tickets": [1043], "est": 2.25},
        ],
        "deploys": [{"window": 1, "when": "end"}],
        "owner": [
            {"label": "Customer report copy", "tickets": [1044], "starts_when": "You post the Excel layout (10 Dec)",
             "est": "3–4 h"},
            {"label": "Live-data clean-up: activities as a layer, shorter tag names", "tickets": [1045],
             "starts_when": "You supply the workbook and approve the dry run", "est": "4–8 h"},
        ],
    }


class TimelineTest(unittest.TestCase):
    def test_reference_uses_stage_lengths_and_serializes_the_merge_queue(self):
        chart = calculate_timeline(reference_plan(), time("2026-12-09T22:57:00Z"))
        self.assertIsNone(chart["now"])

        def offsets(row):
            return [(bar.stage, (bar.start - chart["start"]).total_seconds() / 3600,
                     (bar.end - chart["start"]).total_seconds() / 3600) for bar in row.bars]

        self.assertEqual([(row.label, offsets(row)) for row in chart["rows"]], [
            ("Small fixes", [("build", 0, 1.25), ("merge", 1.25, 2.25)]),
            ("Scope", [("build", 1.25, 2.5), ("wait", 2.5, 3), ("merge", 3, 3.75)]),
            ("Progress", [("build", 0, 2.25), ("wait", 2.25, 3.75), ("merge", 3.75, 4.75)]),
            ("Jira export", [("build", 1.25, 3.25), ("wait", 3.25, 4.75), ("merge", 4.75, 5.75)]),
            ("Billing packages", [("build", 0, 2.25), ("wait", 2.25, 5.75), ("merge", 5.75, 6.75)]),
            ("Go live", [("live", 6.75, 7.5)]),
        ])
        self.assertEqual([row.end.strftime("%d %H:%M") for row in chart["rows"]],
                         ["10 01:15", "10 02:45", "10 03:45", "10 04:45", "10 05:45", "10 06:30"])
        self.assertEqual(chart["after"][0], ("Customer report copy [#1044]", "You post the Excel layout (10 Dec)", "3–4 h"))

    def test_timezone_label_includes_day_rollover_and_daylight_saving(self):
        chart = calculate_timeline(reference_plan(), time("2026-12-09T23:15:00Z"))
        self.assertEqual(timeline_label(chart["start"], chart["zone"], chart["start"].date()),
                         "23:00 UTC / 10 Dec 00:00 CET")
        summer = time("2026-06-05T23:30:00Z")
        self.assertEqual(timeline_label(summer, chart["zone"], summer.date()), "23:30 UTC / 6 Jun 01:30 CEST")

    def test_actual_times_shift_estimates_and_draw_measured_elapsed_work(self):
        plan = reference_plan()
        plan["order"][0].update(started_at="2026-12-09T23:20:00Z", finished_at="2026-12-10T02:30:00Z")
        plan["order"][1]["started_at"] = "2026-12-10T00:35:00Z"
        now = time("2026-12-10T02:35:00Z")

        first, second, *rest = calculate_timeline(plan, now)["rows"]
        self.assertTrue(first.end_recorded)
        self.assertEqual(first.bars, [
            ("work", time("2026-12-09T23:20:00Z"), time("2026-12-10T02:30:00Z"), True, True)
        ])
        self.assertEqual(second.bars[0], ("build", time("2026-12-10T00:35:00Z"),
                                          time("2026-12-10T01:50:00Z"), True, False))
        self.assertEqual(second.bars[-1].start, first.end)
        self.assertEqual(rest[0].bars[-1].start, second.end)
        self.assertEqual(calculate_timeline(plan, now)["now"], now)

    def test_uses_recorded_stage_and_deploy_boundaries_when_available(self):
        plan = reference_plan()
        first = plan["order"][0]
        first.update(started_at="2026-12-09T23:00:00Z", build_finished_at="2026-12-10T00:00:00Z",
                     merge_started_at="2026-12-10T00:25:00Z", finished_at="2026-12-10T01:00:00Z")
        plan["deploys"][0].update(started_at="2026-12-10T07:00:00Z", at="2026-12-10T07:30:00Z")
        chart = calculate_timeline(plan, time("2026-12-10T09:00:00Z"))
        self.assertEqual([bar.stage for bar in chart["rows"][0].bars], ["build", "wait", "merge"])
        self.assertTrue(all(bar.start_recorded and bar.end_recorded for bar in chart["rows"][0].bars))
        self.assertEqual(chart["rows"][-1].bars[0], (
            "live", time("2026-12-10T07:00:00Z"), time("2026-12-10T07:30:00Z"), True, True
        ))

    def test_missing_estimates_stay_unknown_and_known_builds_still_draw(self):
        plan = {
            "started_at": "2026-12-09T22:57:00Z",
            "timeline": {"defaults": {"merge": None}},
            "order": [{"id": "A"}, {"id": "B", "est": "30 min"}, {"id": "C", "status": "needs-owner"}],
            "deploys": [{"when": "later"}],
        }
        chart = calculate_timeline(plan, time("2026-12-09T23:00:00Z"))
        first, second, deploy = chart["rows"]
        self.assertEqual(first.unknown, ["Build", "Waits for its turn", "Review, checks, merge"])
        self.assertEqual([bar.stage for bar in second.bars], ["build"])
        self.assertEqual(second.unknown, ["Waits for its turn", "Review, checks, merge"])
        self.assertEqual(deploy.unknown, ["Go live"])
        self.assertEqual(chart["after"], [("C", "Unknown", "Unknown")])


class TimelineCommandTest(unittest.TestCase):
    def run_timeline(self, source, *args):
        return subprocess.run([str(WAVE), "timeline", "--state-file", str(source), *args],
                              capture_output=True, text=True)

    def test_writes_one_html_page_without_changing_state_and_escapes_plan_text(self):
        with TemporaryDirectory() as directory:
            source = Path(directory) / "state.json"
            plan = reference_plan()
            plan["order"][0]["label"] = '<script>alert("private")</script>'
            original = json.dumps(plan)
            source.write_text(original, encoding="utf-8")

            result = self.run_timeline(source)
            self.assertEqual(result.returncode, 0, result.stderr)
            output = source.with_name("timeline.html")
            page = output.read_text(encoding="utf-8")
            self.assertIn('tabindex="0" role="img"', page)
            self.assertIn("var(--background, Canvas) 4px 5px", page)
            self.assertNotIn("Canvas 4px", page)
            self.assertNotRegex(page, r"\.wait\s*,\s*\.estimate-key|\.estimate-key\s*,\s*\.wait")
            self.assertIn("&lt;script&gt;alert", page)
            self.assertNotIn('<script>alert("private")</script>', page)
            self.assertIn("Merged ≈ 10 Dec 01:15 UTC / 02:15 CET", page)
            self.assertIn("You post the Excel layout (10 Dec)", page)
            self.assertEqual(source.read_text(encoding="utf-8"), original)
            self.assertEqual(set(Path(directory).iterdir()), {source, output})

    def test_invalid_state_creates_no_output(self):
        with TemporaryDirectory() as directory:
            source = Path(directory) / "state.json"
            for invalid, expected in [
                ("{", "batch state must be a JSON object"),
                (json.dumps(reference_plan() | {"order": {"id": "A"}}), "batch order must be a list"),
                (json.dumps(reference_plan() | {"timeline": {"timezone": "No/Such_Zone"}}), "IANA time zone"),
                (json.dumps(reference_plan() | {"started_at": "yesterday"}), "ISO 8601 time"),
            ]:
                with self.subTest(invalid=invalid):
                    source.write_text(invalid, encoding="utf-8")
                    result = self.run_timeline(source)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn(expected, result.stderr)
                    self.assertEqual(list(Path(directory).iterdir()), [source])

    def test_invalid_durations_and_deploy_when_create_no_output(self):
        with TemporaryDirectory() as directory:
            source = Path(directory) / "state.json"
            for section, field, value in [
                ("order", "est", "2 hours"),
                ("order", "merge", "45m"),
                ("order", "start_after", "soon"),
                ("order", "est", True),
                ("order", "est", -1),
                ("deploys", "when", 1),
            ]:
                with self.subTest(section=section, field=field, value=value):
                    plan = reference_plan()
                    plan[section][0][field] = value
                    source.write_text(json.dumps(plan), encoding="utf-8")
                    result = self.run_timeline(source)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn(f"{section}.{field} must be", result.stderr)
                    self.assertIn(f"got {value!r}", result.stderr)
                    self.assertFalse(source.with_name("timeline.html").exists())

    def test_refuses_to_write_over_state_or_an_alias(self):
        with TemporaryDirectory() as directory:
            source = Path(directory) / "state.json"
            original = json.dumps(reference_plan())
            source.write_text(original, encoding="utf-8")
            alias = Path(directory) / "alias.html"
            os.link(source, alias)

            for output in (source, alias):
                with self.subTest(output=output):
                    result = self.run_timeline(source, "--output", str(output))
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn("separate from the batch state", result.stderr)
                    self.assertEqual(output.read_text(encoding="utf-8"), original)
