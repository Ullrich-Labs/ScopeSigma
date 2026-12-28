import unittest
from unittest.mock import Mock, patch

import build


class ManualTargetTest(unittest.TestCase):
    def test_served_manual_can_be_requested_alongside_other_targets(self):
        calls = Mock()
        with (
            patch.object(build.sys, "argv", ["build.py", "served-manual", "install-linux"]),
            patch.object(build, "env", return_value="chromium"),
            patch.object(build, "write_served_manual", calls.write_served),
            patch.object(build, "render_flow", calls.render_flow),
        ):
            build.main()

        self.assertEqual(
            [entry[0] for entry in calls.mock_calls],
            ["render_flow", "write_served"],
        )

    def test_served_manual_alone_does_not_need_chromium(self):
        with (
            patch.object(build.sys, "argv", ["build.py", "served-manual"]),
            patch.object(build, "env", side_effect=AssertionError("unexpected renderer")),
            patch.object(build, "write_served_manual") as write_served,
        ):
            build.main()

        write_served.assert_called_once_with()


if __name__ == "__main__":
    unittest.main()
