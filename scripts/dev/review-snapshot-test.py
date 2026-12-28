"""CLI tests using disposable Git worktrees with no Docker or live data."""
import os
from pathlib import Path
import select
import signal
import subprocess
import sys
import tempfile
import unittest


HELPER = Path(__file__).resolve().with_name("review-snapshot.sh")
ROOT = HELPER.parents[2]
MODES = ("HEAD", "--worktree")
TEST_SCRIPT = "scripts/dev/snapshot-fixture-test.py"
TEST_COMMAND = ("python3", "-B", TEST_SCRIPT)


class ReviewSnapshotTests(unittest.TestCase):
    def test_rejects_unlisted_commands_before_creating_snapshot(self):
        for command in (
            ("sh",), ("bash", "-c", "true"), ("rm", "-f", "file"),
            ("git", "push"), ("python3", "-c", "pass"),
            ("python3", "-B", "/scripts/dev/example-test.py"),
            ("python3", "-B", "scripts/dev/../example-test.py"),
            ("bash", "-n", "/example.sh"), ("bash", "-n", "../example.sh"),
            ("git", "diff", "--check", "--ext-diff"),
        ):
            with self.subTest(command=command):
                result = subprocess.run([str(HELPER), "HEAD", "--", *command],
                                        cwd=self.worktree, env=self.env, text=True,
                                        capture_output=True, timeout=5)
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertIn("allowed command", result.stderr)
                self.assertFalse((self.worktree / ".tmp").exists())

    def setUp(self):
        scratch = ROOT / ".tmp"
        scratch.mkdir(exist_ok=True)
        fixtures = tempfile.TemporaryDirectory(prefix="review-snapshot-test.", dir=scratch)
        self.addCleanup(fixtures.cleanup)
        self.fixture = Path(fixtures.name)
        self.primary = self.fixture / "primary"
        self.worktree = self.fixture / "linked worktree"
        self.env = {
            **os.environ,
            "GIT_CEILING_DIRECTORIES": str(self.fixture),
        }
        self.git("clone", "-q", "--shared", "--no-checkout", str(ROOT), str(self.primary))
        self.git("-C", str(self.primary), "worktree", "add", "-q", "--detach",
                 str(self.worktree), "HEAD")

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.fixture, env=self.env, text=True)

    def write_test(self, source):
        (self.worktree / TEST_SCRIPT).write_text(source)

    def archive_fixture(self, *paths):
        self.git("-C", str(self.worktree), "add", "--", *paths)
        return self.git("-C", str(self.worktree), "write-tree").strip()

    def command(self, *args, paths=(), mode="HEAD"):
        selection = ["--paths", *paths] if paths else []
        return [str(HELPER), mode, *selection, "--", *(args or TEST_COMMAND)]

    def invoke(self, *args, paths=(), mode="HEAD", cwd=None):
        return subprocess.run(self.command(*args, paths=paths, mode=mode),
                              cwd=cwd or self.worktree, env=self.env, text=True,
                              capture_output=True, timeout=10)

    def assert_scratch_empty(self):
        scratch = self.worktree / ".tmp"
        self.assertFalse(scratch.exists() and any(scratch.iterdir()))

    def assert_cleaned(self, snapshot):
        path = Path(snapshot)
        self.assertTrue(path.is_relative_to(self.worktree / ".tmp"), path)
        self.assertFalse(path.exists(), path)

    def test_archives_only_named_paths_from_the_revision(self):
        expected = (self.worktree / "AGENTS.md").read_text()
        (self.worktree / "AGENTS.md").write_text("uncommitted contents")
        self.write_test(
            "from pathlib import Path; "
            "assert sorted(p.name for p in Path.cwd().iterdir()) == ['AGENTS.md', 'docs', 'scripts']; "
            "assert sorted(p.name for p in Path('docs').iterdir()) == ['agents']; "
            "assert Path('docs/agents/operating-policy.md').is_file(); "
            f"assert Path('AGENTS.md').read_text() == {expected!r}; print(Path.cwd())"
        )
        tree = self.archive_fixture(TEST_SCRIPT)
        result = self.invoke(paths=(TEST_SCRIPT, "AGENTS.md", "docs/agents/operating-policy.md"),
                             mode=tree, cwd=self.worktree / "scripts")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assert_cleaned(result.stdout.strip())

    def test_copies_only_named_worktree_paths_including_uncommitted_files(self):
        (self.worktree / "AGENTS.md").write_text("modified")
        (self.worktree / "unrequested.txt").write_text("outside selection")
        selected = self.worktree / "new files"
        selected.mkdir()
        (selected / "untracked.txt").write_text("new")
        (selected / ".git").write_text("nested Git metadata")
        (selected / "node_modules").mkdir()
        (selected / "node_modules" / "dependency").touch()
        self.write_test(
            "from pathlib import Path; "
            "assert sorted(p.name for p in Path.cwd().iterdir()) == ['AGENTS.md', 'new files', 'scripts']; "
            "assert Path('AGENTS.md').read_text() == 'modified'; "
            "assert sorted(p.name for p in Path('new files').iterdir()) == ['untracked.txt']; "
            "assert Path('new files/untracked.txt').read_text() == 'new'; print(Path.cwd())"
        )
        result = self.invoke(paths=(TEST_SCRIPT, "AGENTS.md", "new files"), mode="--worktree")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assert_cleaned(result.stdout.strip())

    def test_defaults_to_the_whole_revision(self):
        self.write_test(
            "from pathlib import Path; "
            "assert Path('AGENTS.md').is_file() and Path('scripts/gate.sh').is_file(); "
            "print(Path.cwd())"
        )
        result = self.invoke(mode=self.archive_fixture(TEST_SCRIPT))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assert_cleaned(result.stdout.strip())

    def test_propagates_failure_and_cleans_up(self):
        self.write_test("import os, sys; print(os.getcwd()); sys.exit(37)")
        for mode in (self.archive_fixture(TEST_SCRIPT), "--worktree"):
            with self.subTest(mode=mode):
                result = self.invoke(paths=(TEST_SCRIPT,), mode=mode)
                self.assertEqual(result.returncode, 37, result.stderr)
                self.assert_cleaned(result.stdout.strip())

    def test_cleans_up_if_export_fails(self):
        for mode in MODES:
            with self.subTest(mode=mode):
                result = self.invoke(paths=("missing.txt",), mode=mode)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("missing.txt", result.stderr)
                self.assertEqual(result.stdout, "")
                self.assert_scratch_empty()

    def interrupt_when_ready(self, command, sig):
        with subprocess.Popen(command, cwd=self.worktree, env=self.env, text=True,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE) as process:
            try:
                self.assertTrue(select.select([process.stderr], [], [], 5)[0],
                                "snapshot process did not signal readiness")
                ready = process.stderr.readline().strip()
                self.assertTrue(ready)
                process.send_signal(sig)
                _, stderr = process.communicate(timeout=5)
                self.assertEqual(process.returncode, 128 + sig, stderr)
                self.assert_scratch_empty()
                return ready
            finally:
                if process.poll() is None:
                    process.terminate()
                    process.wait(timeout=5)

    def test_cleans_up_on_interrupt_and_terminates_grandchild(self):
        self.write_test(
            "import signal, subprocess, sys\n"
            "child = subprocess.Popen([sys.executable, '-c', 'import signal; signal.pause()'])\n"
            "print(child.pid, file=sys.stderr, flush=True)\n"
            "signal.pause()\n"
        )
        for mode in (self.archive_fixture(TEST_SCRIPT), "--worktree"):
            for sig in (signal.SIGINT, signal.SIGTERM):
                with self.subTest(mode=mode, signal=sig.name):
                    ready = self.interrupt_when_ready(self.command(paths=(TEST_SCRIPT,), mode=mode), sig)
                    status = Path("/proc", ready, "stat")
                    try:
                        state = status.read_text().rsplit(")", 1)[1].split()[0]
                    except FileNotFoundError:
                        continue
                    self.assertEqual(state, "Z", f"grandchild {ready} is still running")

    def test_cleans_up_on_signal_during_export(self):
        bin_dir = self.fixture / "bin"
        bin_dir.mkdir()
        tar = bin_dir / "tar"
        tar.write_text(
            f"#!{sys.executable}\n"
            "import signal, sys\n"
            "if '-xf' in sys.argv:\n"
            "    print('extracting', file=sys.stderr, flush=True)\n"
            "signal.pause()\n"
        )
        tar.chmod(0o755)
        self.env["PATH"] = str(bin_dir) + os.pathsep + self.env["PATH"]
        for mode in MODES:
            with self.subTest(mode=mode):
                ready = self.interrupt_when_ready(self.command(paths=("AGENTS.md",), mode=mode),
                                                  signal.SIGTERM)
                self.assertEqual(ready, "extracting")

    def test_cleans_up_read_only_directory(self):
        self.write_test(
            "from pathlib import Path; "
            "directory = Path('read-only'); directory.mkdir(); "
            "(directory / 'child').touch(); directory.chmod(0o555); print(Path.cwd())"
        )
        result = self.invoke(paths=(TEST_SCRIPT,), mode="--worktree")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assert_cleaned(result.stdout.strip())

    def test_refuses_selected_and_nested_symlinks_after_export(self):
        outside = self.fixture / "outside.txt"
        outside.write_text("outside")
        link = self.worktree / "selected-link"
        link.symlink_to("AGENTS.md")
        nested = self.worktree / "linked-directory"
        nested.mkdir()
        (nested / "external").symlink_to(outside)
        tree = self.archive_fixture(link.name, nested.name)
        for mode in (tree, "--worktree"):
            for path in (link.name, nested.name):
                with self.subTest(mode=mode, path=path):
                    result = self.invoke("git", "diff", "--check", paths=(path,), mode=mode)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn("snapshot contains a symlink", result.stderr)
                    self.assert_scratch_empty()
                    self.assertEqual(outside.read_text(), "outside")

    def test_refuses_traversal_and_option_like_revision_or_paths(self):
        for mode, path, message in (
            ("HEAD", "../AGENTS.md", "invalid snapshot path"),
            ("--worktree", "scripts/../AGENTS.md", "invalid snapshot path"),
            ("HEAD", "-AGENTS.md", "invalid snapshot path"),
            ("--worktree", "--exclude=*", "invalid snapshot path"),
            ("--all", "AGENTS.md", "invalid revision"),
        ):
            with self.subTest(mode=mode, path=path):
                result = self.invoke(paths=(path,), mode=mode)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(message, result.stderr)
                self.assertFalse((self.worktree / ".tmp").exists())

    def test_other_allowed_checks_and_missing_command_file(self):
        test = "scripts/dev/snapshot-fixture-test.sh"
        script = self.worktree / test
        script.write_text("#!/usr/bin/env bash\nprintf '%s\\n' 'test ran'\n")
        script.chmod(0o755)
        result = self.invoke(test, paths=(test,), mode="--worktree")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "test ran\n")
        result = self.invoke("bash", "-n", test, paths=(test,), mode="--worktree")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "")
        result = self.invoke("git", "diff", "--check", paths=("AGENTS.md",))
        self.assertEqual(result.returncode, 0, result.stderr)
        result = self.invoke(test, paths=("AGENTS.md",))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("command file is missing from the snapshot", result.stderr)
        self.assert_scratch_empty()

    def test_refuses_snapshot_parent_symlink_outside_the_worktree(self):
        outside = self.fixture / "outside scratch"
        outside.mkdir()
        (self.worktree / ".tmp").symlink_to(outside, target_is_directory=True)
        for mode in MODES:
            with self.subTest(mode=mode):
                result = self.invoke(paths=("AGENTS.md",), mode=mode)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("inside the worktree", result.stderr)
                self.assertEqual(result.stdout, "")
                self.assertEqual(list(outside.iterdir()), [])

    def test_refuses_caller_outside_a_linked_worktree(self):
        outside = self.fixture / "outside"
        outside.mkdir()
        for mode in MODES:
            for cwd in (outside, self.primary):
                with self.subTest(mode=mode, cwd=cwd.name):
                    result = self.invoke(paths=("AGENTS.md",), mode=mode, cwd=cwd)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn("linked Git worktree", result.stderr)
                    self.assertEqual(result.stdout, "")

    def test_refuses_served_linked_worktree(self):
        (self.worktree / ".scopesigma-served-checkout").touch()
        for mode in MODES:
            with self.subTest(mode=mode):
                result = self.invoke(paths=("AGENTS.md",), mode=mode)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("served checkout", result.stderr)
                self.assertEqual(result.stdout, "")

    def test_refuses_worktree_paths_through_symlinks(self):
        (self.fixture / "outside.txt").touch()
        (self.worktree / "link").symlink_to(self.fixture, target_is_directory=True)
        result = self.invoke(paths=("link/outside.txt",), mode="--worktree")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("passes through a symlink", result.stderr)
        self.assertEqual(result.stdout, "")


if __name__ == "__main__":
    unittest.main()
