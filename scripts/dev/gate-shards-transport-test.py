"""Fast transport contract tests: no Docker, SSH or test databases."""
from contextlib import ExitStack
import fcntl
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import subprocess
import shlex
import shutil
import signal
import sys
import tarfile
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('gate_shards', Path(__file__).with_name('gate-shards.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def process_start(pid):
    try:
        stat = Path('/proc', str(pid), 'stat').read_text().rpartition(')')[2].split()
    except (FileNotFoundError, ProcessLookupError):
        return None
    return stat[19] if stat[0] != 'Z' else None


def wait_for_record(path):
    deadline = time.monotonic() + 2
    while time.monotonic() < deadline:
        if path.exists() and path.read_text().strip():
            return
        time.sleep(0.01)
    raise AssertionError(f'Fixture did not publish {path.name}')


def fixture_running(pid_file):
    pid, start = pid_file.read_text().split()
    return process_start(pid) == start


def kill_fixture(pid_file):
    pid, start = pid_file.read_text().split()
    try:
        fd = os.pidfd_open(int(pid))
    except ProcessLookupError:
        return
    try:
        if process_start(pid) == start:
            signal.pidfd_send_signal(fd, signal.SIGKILL)
    except ProcessLookupError:
        pass
    finally:
        os.close(fd)


class TransportTests(unittest.TestCase):
    def test_fixture_cleanup_skips_exited_or_reused_pids(self):
        with tempfile.TemporaryDirectory() as directory:
            record = Path(directory, 'fixture.pid')
            gone = subprocess.Popen(['true'])
            gone.wait(timeout=2)
            with patch.object(os, 'kill') as kill, patch.object(signal, 'pidfd_send_signal') as pidfd_signal:
                for pid in (gone.pid, os.getpid()):
                    record.write_text(f'{pid} 0')
                    kill_fixture(record)
                kill.assert_not_called()
                pidfd_signal.assert_not_called()

    def run_cancel_payload(self, record, *mocks):
        commands = []
        self.assertEqual(self.scenario(remote_timeout=True, cancel_commands=commands), 1)
        command, = commands
        self.assertEqual(command[:2], ['python3', '-c'])
        with ExitStack() as stack:
            for mock in mocks:
                stack.enter_context(mock)
            stack.enter_context(patch.object(sys, 'argv', ['-c', str(record), '0']))
            with self.assertRaises(SystemExit) as result:
                exec(command[2], {'__name__': '__main__'})
        return result.exception.code

    def test_remote_cancel_refuses_foreign_owned_open_record(self):
        with tempfile.TemporaryDirectory() as directory:
            record = Path(directory, 'control')
            pid = os.getpid()
            record.write_text(f'{pid} {process_start(pid)}\n')
            record.chmod(0o600)
            info = record.stat()
            real_fstat = os.fstat

            def foreign_owner(fd):
                actual = real_fstat(fd)
                if (actual.st_dev, actual.st_ino) == (info.st_dev, info.st_ino):
                    return SimpleNamespace(st_uid=os.geteuid() + 1, st_mode=actual.st_mode)
                return actual

            with patch.object(os, 'pidfd_open') as open_pidfd:
                status = self.run_cancel_payload(record, patch.object(os, 'fstat', foreign_owner))
            self.assertNotEqual(status, 0)
            open_pidfd.assert_not_called()

    def test_remote_cancel_refuses_stale_start_time(self):
        with tempfile.TemporaryDirectory() as directory, open(os.devnull, 'rb') as pinned:
            record = Path(directory, 'control')
            pid = os.getpid()
            stale_start = int(process_start(pid)) + 1
            record.write_text(f'{pid} {stale_start}\n')
            record.chmod(0o600)

            with (
                patch.object(os, 'pidfd_open', side_effect=lambda pid: os.dup(pinned.fileno())) as open_pidfd,
                patch.object(signal, 'pidfd_send_signal') as pidfd_signal,
                patch.object(os, 'kill') as numeric_signal,
            ):
                status = self.run_cancel_payload(record)
            open_pidfd.assert_called_once_with(pid)
            pidfd_signal.assert_not_called()
            numeric_signal.assert_not_called()
            self.assertNotEqual(status, 0)

    def test_remote_cancel_refuses_symlinked_record(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory, 'target')
            pid = os.getpid()
            target.write_text(f'{pid} {process_start(pid)}\n')
            target.chmod(0o600)
            record = Path(directory, 'control')
            record.symlink_to(target)

            with patch.object(os, 'pidfd_open') as open_pidfd:
                status = self.run_cancel_payload(record)
            self.assertNotEqual(status, 0)
            open_pidfd.assert_not_called()

    def test_remote_cancel_refuses_non_regular_record(self):
        def blocking_fifo(signum, frame):
            self.fail('Cancellation blocked on the FIFO')

        with tempfile.TemporaryDirectory() as directory, open(os.devnull, 'rb') as pinned:
            record = Path(directory, 'control')
            os.mkfifo(record, 0o600)
            pid = os.getpid()
            # Keep the queued record available with no writer attached during cancel.
            with os.fdopen(os.open(record, os.O_RDONLY | os.O_NONBLOCK), 'rb'):
                with record.open('wb') as writer:
                    writer.write(f'{pid} {process_start(pid)}\n'.encode('ascii'))
                previous_handler = signal.signal(signal.SIGALRM, blocking_fifo)
                try:
                    signal.setitimer(signal.ITIMER_REAL, 5)
                    with (
                        patch.object(os, 'pidfd_open', side_effect=lambda pid: os.dup(pinned.fileno())) as open_pidfd,
                        patch.object(signal, 'pidfd_send_signal') as pidfd_signal,
                        patch.object(os, 'kill') as numeric_signal,
                    ):
                        status = self.run_cancel_payload(record)
                finally:
                    signal.setitimer(signal.ITIMER_REAL, 0)
                    signal.signal(signal.SIGALRM, previous_handler)
            open_pidfd.assert_not_called()
            pidfd_signal.assert_not_called()
            numeric_signal.assert_not_called()
            self.assertNotEqual(status, 0)

    def test_remote_cancel_refuses_group_or_world_writable_record(self):
        with tempfile.TemporaryDirectory() as directory:
            record = Path(directory, 'control')
            pid = os.getpid()
            record.write_text(f'{pid} {process_start(pid)}\n')
            for mode in (0o620, 0o602):
                with self.subTest(mode=oct(mode)), patch.object(os, 'pidfd_open') as open_pidfd:
                    os.chmod(record, mode)
                    status = self.run_cancel_payload(record)
                    self.assertNotEqual(status, 0)
                    open_pidfd.assert_not_called()

    def test_remote_cancel_does_not_signal_pid_reused_after_start_check(self):
        with tempfile.TemporaryDirectory() as directory:
            record = Path(directory, 'control')
            pid = os.getpid()
            record.write_text(f'{pid} {process_start(pid)}\n')
            record.chmod(0o600)
            stat_path = f'/proc/{pid}/stat'
            real_open = open
            events = []
            pinned_fd = os.open(os.devnull, os.O_RDONLY)

            def open_pidfd(target):
                self.assertEqual(target, pid)
                events.append('pin')
                return os.dup(pinned_fd)

            def read_stat(path, *args, **kwargs):
                if os.fspath(path) == stat_path:
                    events.append('check')
                return real_open(path, *args, **kwargs)

            def signal_exit(fd, sig):
                self.assertEqual(os.fstat(fd), os.fstat(pinned_fd))
                self.assertEqual(sig, signal.SIGTERM)
                events.append('signal')
                # The checked process exited and its numeric PID now names
                # a replacement. The descriptor still denotes the old process.
                raise ProcessLookupError

            try:
                with patch.object(os, 'kill') as numeric_signal:
                    status = self.run_cancel_payload(
                        record, patch.object(os, 'pidfd_open', open_pidfd),
                        patch('builtins.open', read_stat),
                        patch.object(signal, 'pidfd_send_signal', signal_exit),
                    )
                self.assertNotEqual(status, 0)
                numeric_signal.assert_not_called()
                self.assertEqual(events, ['pin', 'check', 'signal'])
            finally:
                os.close(pinned_fd)

    def test_budget_covers_each_cancellation_phase(self):
        for cleanup_timeout in ('1', '30', '90'):
            with self.subTest(cleanup_timeout=cleanup_timeout), patch.dict(
                os.environ, {'GATE_CLEANUP_TIMEOUT': cleanup_timeout}
            ):
                budget = module.cleanup_budget()
                self.assertGreaterEqual(budget.ssh_cancel, budget.ssh_connect + budget.remote_control_wait)
                self.assertEqual(
                    budget.remote_cleanup_wait,
                    budget.worker_term_wait + budget.remote_group_kill + budget.remote_teardown,
                )
                self.assertEqual(budget.combine_cleanup_wait, budget.combine_remove_window + 2 * budget.bounded_reap)
                supervisor_wait = budget.supervisor_cancel_wait - budget.supervisor_exit_margin
                self.assertGreater(budget.combine_remove_window, budget.container_remove + budget.combine_settle)
                self.assertGreaterEqual(supervisor_wait, budget.cancel_poll + budget.bounded_reap)
                self.assertGreaterEqual(supervisor_wait, budget.cancel_poll + budget.evidence_copy)
                self.assertGreaterEqual(supervisor_wait, budget.cancel_poll + budget.combine_cleanup_wait)
                self.assertGreaterEqual(
                    supervisor_wait,
                    budget.cancel_poll + budget.ssh_cancel + budget.bounded_reap
                    + budget.worker_term_wait + budget.local_group_kill + budget.local_reap
                    + budget.remote_cleanup_wait + 2 * budget.ssh_reap,
                )

    def test_supervisor_cancellation_reaps_children_and_releases_lock(self):
        self.supervisor_scenarios(('ssh', 'worker'))

    def test_combine_term_does_not_wait_for_run_limit(self):
        self.supervisor_scenarios(('combine', 'combine-running'))

    def test_combine_timeout_removes_container(self):
        self.supervisor_scenarios(('combine-timeout',))

    def test_combine_removes_container_created_after_first_remove(self):
        self.supervisor_scenarios(('combine-late-create',))

    def test_combine_preflight_removes_leftovers_or_refuses_to_start(self):
        for removable in (True, False):
            with self.subTest(removable=removable), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                project = 'scopesigma-dev-test'
                (root / '.env').write_text(f'COMPOSE_PROJECT_NAME={project}\n')
                leftovers = {'current-id': f'{project}-combine', 'legacy-id': f'{project}-combine-{"a" * 32}'}
                compose_started = []
                real_popen = subprocess.Popen

                def docker(argv, **kwargs):
                    self.assertEqual(argv[0], 'docker')
                    if argv[1] == 'ps':
                        self.assertIn(f'label=com.docker.compose.project={project}', argv)
                        self.assertIn(f'label=com.docker.compose.project.working_dir={root}', argv)
                        names = {**leftovers, 'worker-id': f'{project}-quality-1'}
                        pattern = next(arg.removeprefix('name=') for arg in argv if arg.startswith('name='))
                        output = ''.join(f'{key}\n' for key, name in names.items() if re.search(pattern, '/' + name))
                        return real_popen(['printf', '%s', output], **kwargs)
                    if argv[1] == 'rm':
                        self.assertIn(argv[-1], leftovers)
                        if removable:
                            del leftovers[argv[-1]]
                        return real_popen(['true' if removable else 'false'], **kwargs)
                    compose_started.append(True)
                    self.assertFalse(leftovers, 'Compose started with leftover combiners')
                    return real_popen(['true'], **kwargs)

                class ShortBudget(type(module.cleanup_budget())):
                    combine_remove_window = 0.5
                    combine_remove_poll = 0.125

                # Advance the retry clock only at each poll. The last mocked
                # Docker call must have a full poll interval, even under load.
                elapsed = 0.0

                def advance(seconds):
                    nonlocal elapsed
                    elapsed += seconds

                clock = time if removable else SimpleNamespace(monotonic=lambda: elapsed, sleep=advance)
                with patch.object(Path, 'cwd', return_value=root), patch.object(module.subprocess, 'Popen', docker), \
                     patch.object(module, 'time', clock):
                    if removable:
                        self.assertEqual(module.combine_evidence(root, ShortBudget(1), lambda: None), 0)
                        self.assertEqual(compose_started, [True])
                    else:
                        with self.assertRaisesRegex(TimeoutError, 'docker rm exited 1'):
                            module.combine_evidence(root, ShortBudget(1), lambda: None)
                        self.assertFalse(compose_started)

    def supervisor_scenarios(self, triggers):
        # Interpose at the precise Popen return boundary, with real children
        # and a real inherited flock descriptor on the supervisor.
        harness = """
import os, pathlib, runpy, shlex, signal, subprocess, sys

path, root, trigger = sys.argv[1:]
root = pathlib.Path(root)
main = runpy.run_path(path)['main']
module = main.__globals__
module['site_config'] = lambda _: dict(REMOTE_SSH_ALIAS='stub', REMOTE_CHECKOUT='/stub',
    REMOTE_WORKTREE_ROOT='/stub', REMOTE_LOCK='/stub', PRIMARY_LABEL='local', REMOTE_LABEL='remote')
real_popen = subprocess.Popen
def record_pid(name, pid):
    stat = pathlib.Path('/proc', str(pid), 'stat').read_text().rpartition(')')[2].split()
    (root / (name + '.pid')).write_text(f'{pid} {stat[19]}')

class ShortBudget(type(module['cleanup_budget']())):
    ssh_reap = 1
    remote_teardown = 1
    remote_control_wait = 2
    worker_exit_margin = 1
    combine_run = 1 if trigger == 'combine-timeout' else 60
    combine_remove_window = 2
    combine_settle = 0.3
    combine_remove_poll = 0.05
budget = ShortBudget(1)
module['cleanup_budget'] = lambda: budget

def spawn(argv, **kwargs):
    if argv[:3] == ['git', 'bundle', 'create']:
        pathlib.Path(argv[3]).touch()
        return real_popen(['true'], **kwargs)
    if argv[0] == 'git':
        assert argv[1] in ('status', 'rev-parse', 'merge-base'), argv
        return real_popen(['printf', '%s', 'a' * 40 if argv[1] == 'rev-parse' else ''], **kwargs)
    role = {'ssh-stub': 'ssh', 'scripts/gate.sh': 'worker', 'docker': 'combine'}.get(argv[0])
    if role == 'ssh' and argv[-1].startswith('python3 -c '):
        command = shlex.split(argv[-1])
        command[-2] = str(root / 'control')
        return real_popen(command, **kwargs)
    if role == 'combine' and argv[1] == 'ps':
        marker = root / 'combine-name'
        name = marker.read_text() if marker.exists() else ''
        if name and (root / name).exists():
            return real_popen(['printf', '%s', name], **kwargs)
        if name:
            (root / 'first-remove').touch()
        return real_popen(['true'], **kwargs)
    if role == 'combine' and argv[1] == 'rm':
        path = root / argv[-1]
        if path.exists():
            path.unlink()
            return real_popen(['true'], **kwargs)
        (root / 'first-remove').touch()
        return real_popen(['bash', '-c', 'printf "No such container: %s\\n" "$1" >&2; exit 1',
                           'fixture-rm', argv[-1]], **kwargs)
    assert role is not None, argv
    if role == 'combine':
        name = argv[argv.index('--name') + 1] if '--name' in argv else 'anonymous'
        if trigger in ('combine', 'combine-running'):
            (root / 'combine-run-limit').write_text(argv[argv.index('timeout') + 2])
        if trigger != 'combine-late-create':
            (root / name).touch()
        (root / 'combine-name').write_text(name)
    if trigger.startswith('combine') and role != 'combine':
        child = ['true']
    elif role == 'ssh':
        # The second SSH command arrives before the first has published its PID.
        child = ['bash', '-c', '''
            trap 'touch peer-cancelled; exit 0' TERM
            sleep 0.3
            read -r stat < "/proc/$$/stat"
            read -ra fields <<< "${stat##*) }"
            umask 077
            echo "$$ ${fields[19]}" > control
            while :; do sleep 0.01; done
        ''']
    else:
        child = ['sleep', '60']
    process = real_popen(child, **kwargs)
    record_pid(role, process.pid)
    if trigger == role or trigger == 'combine-late-create' and role == 'combine':
        os.kill(os.getpid(), signal.SIGTERM)
    return process
subprocess.Popen = spawn
sys.argv = [path, '--base', 'a' * 40, '--evidence', str(root / 'evidence')]
sys.exit(main())
"""
        for trigger in triggers:
            with self.subTest(trigger=trigger), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                lock = root / 'lock'
                (root / '.env').write_text('COMPOSE_PROJECT_NAME=scopesigma-dev-test\n')
                start = time.monotonic()
                child = subprocess.Popen(
                    ['flock', '-F', lock, sys.executable, '-B', '-c', harness, module.__file__, root, trigger],
                    cwd=root, env={**os.environ, 'SCOPESIGMA_GATE_SSH': 'ssh-stub'},
                    start_new_session=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True,
                )
                daemon = None
                try:
                    if trigger == 'combine-late-create':
                        # The daemon is independent of the Compose client. It publishes
                        # the container only after reconciliation first observes it missing.
                        daemon = subprocess.Popen([sys.executable, '-B', '-c', """
from pathlib import Path
import time
while not Path('first-remove').exists():
    time.sleep(0.01)
time.sleep(0.15)
Path(Path('combine-name').read_text()).touch()
Path('create-completed').touch()
"""], cwd=root)
                    if trigger == 'combine-running':
                        wait_for_record(root / 'combine.pid')
                        child.terminate()
                    _, stderr = child.communicate(timeout=5)
                    if daemon is not None:
                        self.assertEqual(daemon.wait(timeout=2), 0)
                        self.assertTrue((root / 'create-completed').exists())
                    self.assertEqual(child.returncode, 1, stderr)
                    self.assertLess(time.monotonic() - start, module.cleanup_budget().supervisor_cancel_wait)
                    self.assertEqual(subprocess.run(['flock', '-n', lock, 'true']).returncode, 0)
                    for pid_file in root.glob('*.pid'):
                        self.assertFalse(fixture_running(pid_file), pid_file.name)
                    if trigger in ('combine', 'combine-running'):
                        self.assertGreater(float((root / 'combine-run-limit').read_text()), 5,
                                           'normal run limit can mask ignored TERM')
                        self.assertIn('Sharded gate interrupted', stderr)
                    if trigger.startswith('combine'):
                        self.assertFalse((root / (root / 'combine-name').read_text()).exists())
                    else:
                        self.assertTrue((root / 'peer-cancelled').exists())
                        self.assertFalse((root / 'combine-name').exists())
                finally:
                    if daemon is not None and daemon.poll() is None:
                        daemon.kill()
                        daemon.wait(timeout=2)
                    if child.poll() is None:
                        child.kill()
                        child.wait(timeout=2)
                    child.stderr.close()
                    for pid_file in root.glob('*.pid'):
                        kill_fixture(pid_file)

    def test_remote_cancellation_at_worker_assignment_and_during_lock_wait(self):
        self.remote_scenarios(('worker', 'worker-assigned', 'lock'))

    def test_remote_cancellation_during_startup_releases_lock(self):
        self.remote_scenarios(('sweep', 'preparation'))

    def test_remote_sweep_timeout_preserves_recovery_state(self):
        self.remote_scenarios(('sweep-timeout',))

    def test_remote_sweep_limits_matching_records(self):
        self.remote_scenarios(('record-limit',))

    def test_remote_sweep_progresses_past_retained_prefix(self):
        self.remote_scenarios(('held-prefix', 'failing-prefix'))

    def test_next_peer_run_sweeps_interrupted_publication(self):
        self.remote_scenarios(('state-publication', 'control-publication'))

    def test_next_peer_run_removes_locked_git_registration(self):
        self.remote_scenarios(('locked-registration',))

    def test_remote_exit_trap_masks_term_during_teardown(self):
        self.remote_scenarios(('teardown',))

    def test_next_peer_run_sweeps_state_left_at_exit_trap_entry(self):
        self.remote_scenarios(('exit-window', 'exit-window-live'))

    def test_next_peer_run_resumes_partial_teardown(self):
        self.remote_scenarios(('partial-teardown',))

    def test_remote_reads_bundle_and_packs_worker_exit(self):
        self.remote_scenarios(('complete',))

    def remote_scenarios(self, phases):
        for phase in phases:
            with self.subTest(phase=phase), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                bin_dir = root / 'bin'
                bin_dir.mkdir()
                (root / 'registrations').mkdir()
                lock = root / 'lock'
                def token(prefix):
                    return prefix.ljust(32, '0')

                def control_path(prefix):
                    return root / f'scopesigma-gate-{token(prefix)}.pid'

                def recovery_record(character, checkout, state_id=''):
                    path = control_path(character)
                    path.write_text(f'1 0\ngate-shard-v1\n{checkout}\n{root}\n{state_id}\n')
                    return path

                def state_path(prefix):
                    return root / f'.scopesigma-gate-{token(prefix)}'

                control = control_path('a')
                if phase.startswith('sweep'):
                    stale_state = state_path('b')
                    stale_state.mkdir()
                    info = stale_state.stat()
                    stale_record = recovery_record('b', root, f'{info.st_dev}:{info.st_ino}')
                elif phase == 'record-limit':
                    first = recovery_record('b', root)
                    second = recovery_record('c', root)
                elif phase.endswith('-prefix'):
                    retained = [recovery_record(f'{number:02x}', root, '0:0') for number in range(16)]
                    for number in range(16):
                        state_path(f'{number:02x}').mkdir()
                    recoverable = recovery_record('9', root)
                elif phase == 'locked-registration':
                    stale_state = state_path('b')
                    stale_state.mkdir()
                    stale = stale_state / f'gate-{token("b")}'
                    subprocess.run(['git', 'init', '-q', '--template=', root], check=True)
                    git = ['git', '-C', root]
                    subprocess.run([*git, '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false',
                                    '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
                                    'commit', '-qm', 'fixture', '--allow-empty'], check=True)
                    subprocess.run([*git, 'worktree', 'add', '-q', '--detach', stale], check=True)
                    subprocess.run([*git, 'worktree', 'lock', '--reason', 'initializing', stale], check=True)
                    (stale / '.git').unlink()
                    info = stale_state.stat()
                    stale_record = recovery_record('b', root, f'{info.st_dev}:{info.st_ino}')
                    # A worktree an operator locked for inspection is never forced away.
                    inspected_state = state_path('f')
                    inspected_state.mkdir()
                    inspected = inspected_state / f'gate-{token("f")}'
                    subprocess.run([*git, 'worktree', 'add', '-q', '--detach', inspected], check=True)
                    subprocess.run([*git, 'worktree', 'lock', '--reason', 'inspection', inspected], check=True)
                    (inspected / 'notes').write_text('keep')
                    info = inspected_state.stat()
                    inspected_record = recovery_record('f', root, f'{info.st_dev}:{info.st_ino}')
                (bin_dir / 'git').write_text("""#!/bin/bash
shopt -s nullglob
case "$*" in
  *'bundle unbundle'*) [[ "$(<"${@: -1}")" == 'fixture bundle' ]] ;;
  *'worktree add'*)
    worktree=${@: -2:1}
    mkdir -p "$worktree/scripts"
    touch "$worktree/.git"
    cp "$FIXTURE"/worker "$worktree/scripts/gate.sh"
    cp "$FIXTURE"/env-tool "$worktree/scripts/isolated-dev-env.sh"
    printf '%s\n' "$worktree" > "$FIXTURE/registered"
    printf '%s\n' "$worktree" > "$FIXTURE/registrations/${worktree##*/}" ;;
  *'worktree list'*)
    if [[ "$PHASE" == sweep* ]]; then
      record_pid sweep "$$"
      exec sleep 60
    fi
    if [[ "$PHASE" == locked-registration ]]; then "$REAL_GIT" "$@" || exit; fi
    for path in "$FIXTURE"/registrations/*; do
      printf 'worktree %s\\0\\0' "$(<"$path")"
    done ;;
  *'worktree remove'*)
    if [[ "$PHASE" == partial-teardown ]]; then exit 42; fi
    worktree=${@: -1}
    if [[ "$PHASE" == locked-registration && "$worktree" == */gate-b* ]]; then
      exec "$REAL_GIT" "$@"
    fi
    rm -rf "$worktree" "$FIXTURE/registrations/${worktree##*/}" ;;
  'rev-parse HEAD') echo head ;;
  "rev-parse HEAD^{tree}") echo tree ;;
esac
""")
                (bin_dir / 'flock').write_text("""#!/bin/bash
if [[ "$1" == -w ]]; then record_pid flock "$$"; fi
exec /usr/bin/flock "$@"
""")
                # Delay the old setsid launch so its process group cannot exist
                # when the parent enters the TERM trap at worker=$!.
                (bin_dir / 'setsid').write_text("""#!/bin/bash
sleep 0.5
exec /usr/bin/setsid "$@"
""")
                (root / 'worker').write_text("""#!/bin/bash
if [[ "$PHASE" == complete ]]; then
  mkdir -p reports/private/gate/fixture
  exit 3
fi
exec sleep 60
""")
                (root / 'env-tool').write_text("""#!/bin/bash
case "$1" in
  init)
    if /usr/bin/flock -n "$FIXTURE/lock" true; then exit 42; fi
    touch .env
    if [[ "$PHASE" == preparation ]]; then
      record_pid preparation "$$"
      exec sleep 60
    fi ;;
  destroy)
    if [[ -f "$FIXTURE/worker.pid" ]]; then
      read -r pid _ < "$FIXTURE/worker.pid"
      if kill -0 -- "-$pid" 2>/dev/null; then exit 42; fi
    fi
    printf '%s\n' "$PWD" >> "$FIXTURE/destroyed" ;;
esac
""")
                for path in [*bin_dir.iterdir(), root / 'worker', root / 'env-tool']:
                    path.chmod(0o700)
                bash_env = root / 'bash-env'
                bash_env.write_text("""
record_pid() {
  local stat
  local -a fields
  read -r stat < "/proc/$2/stat" || return
  read -ra fields <<< "${stat##*) }"
  printf '%s %s\n' "$2" "${fields[19]}" > "$FIXTURE/$1.pid"
}
inject() {
  if [[ "$PHASE" == worker && "$BASH_COMMAND" == 'worker=$!' ]] ||
    [[ "$PHASE" == worker-assigned && -n "${worker:-}" &&
      ( "$BASH_COMMAND" == 'launch_complete' || "$BASH_COMMAND" == 'wait "$worker"' ) ]]; then
    record_pid worker "${worker:-$!}"
    kill -TERM "$$"
  fi
}
trap inject DEBUG
""")
                env = {**os.environ, 'BASH_ENV': str(bash_env), 'FIXTURE': str(root),
                       'REAL_GIT': shutil.which('git') or '',
                       'PHASE': phase, 'PATH': f'{bin_dir}:{os.environ["PATH"]}'}
                script = module.REMOTE
                if phase == 'teardown':
                    # Inject TERM just after the first trap change in cleanup.
                    first_trap = min(script.index("  trap - EXIT\n"),
                                     script.index("  trap '' INT TERM HUP\n"))
                    boundary = script.index('\n', first_trap) + 1
                    script = script[:boundary] + '  touch "$FIXTURE/injected"; kill -TERM "$$"\n' + script[boundary:]
                if phase.startswith('exit-window'):
                    # Die inside the EXIT handler, before it ignores TERM.
                    injection = """
  if [[ "$PHASE" == exit-window-live ]]; then
    sleep 60 9>&- >/dev/null 2>&1 &
    record_pid survivor "$!"
  fi
  kill -TERM "$$"
"""
                    script = script.replace('cleanup() {\n  status=$?\n',
                                            'cleanup() {\n  status=$?\n' + injection, 1)
                if phase.endswith('-publication'):
                    boundary = ('  mkdir -m 700 -- "$state"\n' if phase == 'state-publication'
                                else 'exec 8>"$control"\n')
                    self.assertIn(boundary, script)
                    if phase == 'state-publication':
                        # Hit the EXIT window as well so the next run sees the
                        # empty directory left by the interrupted preparation.
                        script = script.replace(boundary, boundary + 'kill -TERM "$BASHPID"\n', 1)
                        script = script.replace('cleanup() {\n  status=$?\n',
                                                'cleanup() {\n  status=$?\n  kill -TERM "$$"\n', 1)
                    else:
                        # Stop before taking the lease and bypass EXIT cleanup
                        # so the next run sees the unpublished record.
                        script = script.replace(boundary, boundary + 'trap - EXIT TERM; kill -TERM "$$"\n', 1)
                bundle = root / 'bundle-input'
                bundle.write_text('fixture bundle')

                def command(remote, record, check):
                    return ['bash', '-c', remote, 'fixture', root, root, 'head', 'tree', 'base',
                            'unit', 'm7', '1' if check else '0', '0', record, lock, '', '1', '1', '1', '2',
                            {'sweep': '60', 'sweep-timeout': '1'}.get(phase, '2'),
                            '1' if phase == 'record-limit' else '16']

                def next_run(record, next_phase='check'):
                    result = subprocess.run(command(module.REMOTE, record, True),
                                            input=b'fixture bundle', env={**env, 'PHASE': next_phase},
                                            capture_output=True, timeout=4)
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertFalse(record.exists())
                    return result.stderr

                with lock.open('wb') as lock_file, bundle.open('rb') as source, ExitStack() as leases:
                    if phase == 'lock':
                        fcntl.flock(lock_file, fcntl.LOCK_EX)
                    if phase == 'held-prefix':
                        for record in retained:
                            lease = leases.enter_context(record.open('rb'))
                            fcntl.flock(lease, fcntl.LOCK_EX)
                    child = subprocess.Popen(
                        command(script, control, phase in ('teardown', 'partial-teardown', 'record-limit',
                                                          'locked-registration')
                                or phase.startswith('exit-window') or phase.endswith('-prefix')),
                        start_new_session=True, env=env, stdin=source,
                        stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                    )
                    try:
                        if phase in ('lock', 'sweep', 'preparation'):
                            wait_for_record(root / ('flock.pid' if phase == 'lock' else f'{phase}.pid'))
                            child.terminate()
                        stdout, stderr = child.communicate(timeout=4)
                        if phase.endswith('-prefix'):
                            self.assertEqual(child.returncode, 0, stderr)
                            next_run(control_path('c'))
                            self.assertFalse(recoverable.exists())
                            self.assertTrue(all(record.is_file() for record in retained))
                            continue
                        if phase.endswith('-publication'):
                            expected = 143 if phase == 'state-publication' else -signal.SIGTERM
                            self.assertEqual(child.returncode, expected, stderr)
                            self.assertTrue(control.is_file())
                            state = state_path('a')
                            if phase == 'state-publication':
                                self.assertEqual(list(state.iterdir()), [])
                                self.assertEqual(len(control.read_text().splitlines()), 4)
                                occupied = state_path('d')
                                occupied.mkdir()
                                (occupied / 'keep').touch()
                                occupied_record = recovery_record('d', root)
                                unverified = state_path('e')
                                unverified.mkdir()
                                unverified_record = recovery_record('e', root, '0:0')
                                unverified_record.write_text(unverified_record.read_text().removesuffix('\n'))
                            else:
                                self.assertEqual(control.read_bytes(), b'')
                                self.assertFalse(state.exists())
                                target = root / 'target'
                                target.touch()
                                link = control_path('d')
                                link.symlink_to(target)
                                with control.open('rb') as lease:
                                    fcntl.flock(lease, fcntl.LOCK_EX)
                                    next_run(control_path('c'))
                                    self.assertTrue(control.is_file())
                                # A recent unpublished record may belong to a publisher (of
                                # any revision) between creating it and writing its header.
                                self.assertIn(b'unpublished record is recent', next_run(control_path('c')))
                                self.assertTrue(control.is_file())
                                aged = time.time() - 120
                                os.utime(control, (aged, aged))

                            next_run(control_path('c'))
                            self.assertFalse(control.exists())
                            self.assertFalse(state.exists())
                            if phase == 'state-publication':
                                self.assertTrue((occupied / 'keep').exists())
                                self.assertTrue(occupied_record.is_file())
                                self.assertTrue(unverified.is_dir())
                                self.assertTrue(unverified_record.is_file())
                            else:
                                self.assertTrue(link.is_symlink())
                                self.assertTrue(target.is_file())
                            continue
                        if phase == 'locked-registration':
                            self.assertEqual(child.returncode, 0, stderr)
                            self.assertFalse(stale_record.exists(), stderr)
                            self.assertFalse(stale_state.exists())
                            listing = subprocess.check_output([*git, 'worktree', 'list', '--porcelain'])
                            self.assertNotIn(os.fsencode(stale), listing)
                            self.assertIn(os.fsencode(str(inspected)), listing)
                            self.assertEqual((inspected / 'notes').read_text(), 'keep')
                            self.assertTrue(inspected_record.is_file())
                            self.assertIn(b'Retained peer shard worktree (locked)', stderr)
                            continue
                        if phase.startswith('exit-window') or phase == 'partial-teardown':
                            partial = phase == 'partial-teardown'
                            self.assertEqual(child.returncode, 1 if partial else 143, stderr)
                            self.assertTrue(control.is_file())
                            self.assertEqual((root / 'destroyed').exists(), partial)
                            stale = Path((root / 'registered').read_text().strip())
                            self.assertTrue(stale.is_dir())
                            if partial:
                                self.assertEqual(list(stale.parent.glob('worktrees.*')), [])
                            foreign = recovery_record('f', '/another-repository')
                            unmarked = control_path('e')
                            unmarked.write_text(f'{child.pid}\n')
                            replacement = state_path('d')
                            replacement.mkdir()
                            mismatched = recovery_record('d', root, '0:0')
                            next_control = control_path('b')

                            def retry_teardown():
                                log = next_run(next_control)
                                self.assertTrue(foreign.is_file())
                                self.assertTrue(unmarked.is_file())
                                self.assertTrue(replacement.is_dir())
                                self.assertTrue(mismatched.is_file())
                                return log

                            retained_log = b''
                            if phase == 'exit-window-live':
                                survivor = root / 'survivor.pid'
                                self.assertTrue(fixture_running(survivor))
                                retained_log = retry_teardown()
                                self.assertTrue(control.is_file())
                                self.assertTrue(stale.is_dir())
                                kill_fixture(survivor)
                                deadline = time.monotonic() + 2
                                while fixture_running(survivor) and time.monotonic() < deadline:
                                    time.sleep(0.01)
                                self.assertFalse(fixture_running(survivor))
                            recovery_log = retry_teardown()
                            self.assertFalse(control.exists())
                            self.assertFalse(stale.exists())
                            retry_teardown()
                            self.assertEqual((root / 'destroyed').read_text().splitlines().count(str(stale)), 1)
                            self.assertIn(b'Swept stale peer shard state', recovery_log)
                            if phase == 'exit-window-live':
                                self.assertIn(f'lease held): {control}'.encode(), retained_log)
                            continue
                        if phase == 'record-limit':
                            self.assertFalse(first.exists())
                            self.assertTrue(second.exists())
                            self.assertIn(b'1-record limit', stderr)
                        if phase == 'teardown':
                            self.assertTrue((root / 'injected').exists(), stderr)
                        if phase == 'complete':
                            wait = f'GATE SHARD LOCK WAIT {token("a")}'.encode()
                            done = f'GATE SHARD LOCK DONE {token("a")}'.encode()
                            self.assertLess(stderr.index(wait), stderr.index(done))
                            with tarfile.open(fileobj=io.BytesIO(stdout)) as archive:
                                self.assertEqual(archive.extractfile('./transport-exit-code').read(), b'3\n')
                        expected_status = {'teardown': 0, 'complete': 0, 'record-limit': 0,
                                           'sweep-timeout': 137}.get(phase, 143)
                        self.assertEqual(child.returncode, expected_status, stderr)
                        self.assertFalse(control.exists())
                        if phase != 'lock':
                            self.assertEqual(subprocess.run(['/usr/bin/flock', '-n', lock, 'true']).returncode, 0)
                        if phase.startswith('sweep'):
                            self.assertTrue(stale_state.is_dir())
                            self.assertTrue(stale_record.is_file())
                            self.assertFalse((root / 'registered').exists())
                            if phase == 'sweep-timeout':
                                self.assertIn(b'peer-sweep exceeded the 1-second peer cleanup deadline', stderr)
                        elif phase != 'lock':
                            self.assertFalse(Path((root / 'registered').read_text().strip()).exists())
                        self.assertEqual((root / 'destroyed').exists(), phase != 'lock' and not phase.startswith('sweep'))
                        if phase.startswith('worker'):
                            self.assertTrue((root / 'worker.pid').exists())
                        for pid_file in root.glob('*.pid'):
                            if pid_file.name.startswith('scopesigma-gate-'):
                                continue
                            self.assertFalse(fixture_running(pid_file), pid_file.name)
                    finally:
                        if child.poll() is None:
                            os.killpg(child.pid, signal.SIGKILL)
                            child.wait(timeout=2)
                        child.stdout.close()
                        child.stderr.close()
                        for pid_file in root.glob('*.pid'):
                            if pid_file.name.startswith('scopesigma-gate-'):
                                continue
                            kill_fixture(pid_file)

    def test_kill_and_reap_stops_group_after_leader_exits(self):
        with tempfile.TemporaryDirectory() as directory:
            record = Path(directory, 'plugin.pid')
            leader = subprocess.Popen([sys.executable, '-B', '-c', """
from pathlib import Path
import subprocess, sys
plugin = subprocess.Popen(['sleep', '60'])
stat = Path('/proc', str(plugin.pid), 'stat').read_text().rpartition(')')[2].split()
Path(sys.argv[1]).write_text(f'{plugin.pid} {stat[19]}')
""", record], start_new_session=True)
            try:
                os.waitid(os.P_PID, leader.pid, os.WEXITED | os.WNOWAIT)
                checks = 0
                def check_cancel():
                    nonlocal checks
                    checks += 1
                    if checks == 2:
                        raise module.Cancelled('TERM after the Docker leader exited')
                budget = module.cleanup_budget()
                with self.assertRaises(module.Cancelled):
                    module.wait_for(leader, 'fixture', 2, budget, check_cancel)
                self.assertTrue(fixture_running(record))
                module.kill_and_reap(leader, budget)
                deadline = time.monotonic() + 1
                while fixture_running(record) and time.monotonic() < deadline:
                    time.sleep(0.01)
                self.assertFalse(fixture_running(record), 'Compose plugin survived its exited leader')
            finally:
                if leader.poll() is None:
                    leader.kill()
                    leader.wait(timeout=2)
                if record.exists():
                    kill_fixture(record)

    def test_cancelled_wait_keeps_leader_unreaped_through_group_kill(self):
        with subprocess.Popen(['true'], start_new_session=True) as leader:
            os.waitid(os.P_PID, leader.pid, os.WEXITED | os.WNOWAIT)
            budget = module.cleanup_budget()
            checks = iter((None, module.Cancelled('TERM after leader exit')))

            def check_cancel():
                error = next(checks)
                if error:
                    raise error

            def killpg(pid, sig):
                self.assertEqual((pid, sig), (leader.pid, signal.SIGKILL))
                try:
                    status = os.waitid(os.P_PID, pid, os.WEXITED | os.WNOWAIT)
                except ChildProcessError:
                    self.fail('Leader was reaped before the group signal')
                self.assertEqual(status.si_pid, pid)

            with self.assertRaises(module.Cancelled):
                module.wait_for(leader, 'fixture', 2, budget, check_cancel)
            with patch.object(os, 'killpg', side_effect=killpg) as group_signal:
                module.kill_and_reap(leader, budget)
                group_signal.assert_called_once()
            self.assertEqual(leader.returncode, 0)

    def test_term_during_preflight_git_reaps_stalled_stub(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            record = root / 'status.pid'
            git = root / 'git'
            git.write_text("""#!/bin/bash
case "$*" in
  'rev-parse HEAD') printf '%040d\n' 1 ;;
  'status --porcelain')
    read -r stat < "/proc/$$/stat"
    read -ra fields <<< "${stat##*) }"
    printf '%s %s\n' "$$" "${fields[19]}" > status.pid
    exec sleep 60 ;;
  *) exit 99 ;;
esac
""")
            git.chmod(0o700)
            site = root / 'site'
            site.write_text("""REMOTE_SSH_ALIAS=stub
REMOTE_CHECKOUT=/stub
REMOTE_WORKTREE_ROOT=/stub
REMOTE_LOCK=/stub
PRIMARY_LABEL=local
REMOTE_LABEL=remote
""")
            child = subprocess.Popen(
                [sys.executable, '-B', module.__file__, '--base', 'base', '--evidence', 'evidence'],
                cwd=root, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True,
                env={**os.environ, 'PATH': f'{root}:{os.environ["PATH"]}',
                     'SCOPESIGMA_GATE_SHARDS_FILE': str(site), 'SCOPESIGMA_GATE_SSH': str(root / 'forbidden-ssh')},
            )
            try:
                wait_for_record(record)
                child.terminate()
                try:
                    _, stderr = child.communicate(timeout=2)
                except subprocess.TimeoutExpired:
                    self.fail('Supervisor did not exit within 2s of TERM during git status')
                self.assertEqual(child.returncode, 1, stderr)
                self.assertIn('Sharded gate interrupted', stderr)
                self.assertFalse(fixture_running(record), 'git status survived supervisor cancellation')
            finally:
                if child.poll() is None:
                    child.kill()
                    child.wait(timeout=2)
                child.stderr.close()
                if record.exists():
                    kill_fixture(record)

    def test_wrapper_term_during_bundle_creation_reaps_git(self):
        for mode in ('deferred', 'exited-supervisor'):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                record = root / 'bundle.pid'
                git = root / 'git'
                git.write_text("""#!/bin/bash
case "$*" in
  'rev-parse HEAD'|'rev-parse '*'^{tree}') printf '%040d\n' 1 ;;
  'status --porcelain'|'merge-base --is-ancestor '*) exit 0 ;;
  'bundle create '*)
    touch "$3.lock"
    read -r stat < "/proc/$$/stat"
    read -ra fields <<< "${stat##*) }"
    printf '%s %s\n' "$$" "${fields[19]}" > bundle.pid
    exec sleep 60 ;;
  *) exit 99 ;;
esac
""")
                git.chmod(0o700)
                (root / 'supervisor.py').write_text("""
import subprocess
subprocess.run(['git', 'bundle', 'create', 'source.bundle', 'HEAD'])
""")
                site = root / 'site'
                site.write_text("""REMOTE_SSH_ALIAS=stub
REMOTE_CHECKOUT=/stub
REMOTE_WORKTREE_ROOT=/stub
REMOTE_LOCK=/stub
PRIMARY_LABEL=local
REMOTE_LABEL=remote
""")
                runner = Path(module.__file__).with_name('gate-process.mjs')
                script = f"""
import {{ run }} from {json.dumps(runner.as_uri())};
import {{ setTimeout as delay }} from "node:timers/promises";
const controller = new AbortController();
process.on("SIGTERM", () => controller.abort("SIGTERM"));
const [command, ...args] = process.argv.slice(1);
const result = await run(command, args, {{
  signal: controller.signal, capture: true,
  cancel: async ({{ terminate, completed }}) => {{
    terminate("SIGTERM", true);
    await Promise.race([completed, delay(1000)]);
  }},
}});
process.stderr.write(result.stderr);
process.exitCode = 1;
"""
                supervisor = module.__file__ if mode == 'deferred' else root / 'supervisor.py'
                lock = root / 'lock'
                child = subprocess.Popen(
                    ['flock', '-F', lock, 'node', '--input-type=module', '-e', script, '--', sys.executable, '-B',
                     supervisor, '--base', 'base', '--evidence', 'evidence'],
                    cwd=root, start_new_session=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True,
                    env={**os.environ, 'PATH': f'{root}:{os.environ["PATH"]}',
                         'SCOPESIGMA_GATE_SHARDS_FILE': str(site), 'SCOPESIGMA_GATE_SSH': str(root / 'forbidden-ssh')},
                )
                try:
                    wait_for_record(record)
                    child.terminate()
                    try:
                        _, stderr = child.communicate(timeout=5)
                    except subprocess.TimeoutExpired:
                        self.fail('Git survived wrapper cancellation and kept the output pipe open')
                    self.assertEqual(child.returncode, 1, stderr)
                    self.assertFalse(fixture_running(record), 'Git survived wrapper cancellation')
                    self.assertEqual(subprocess.run(['flock', '-n', lock, 'true']).returncode, 0)
                    if mode == 'deferred':
                        self.assertIn('Sharded gate interrupted', stderr)
                        self.assertFalse((root / 'evidence/source.bundle.lock').exists())
                finally:
                    if child.poll() is None:
                        child.kill()
                        child.wait(timeout=2)
                    child.stderr.close()
                    if record.exists():
                        kill_fixture(record)

    def test_site_config_rejects_code_unknown_and_duplicate_keys(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'site'
            for value in ('REMOTE_LOCK=$(touch /tmp/unwanted)', 'UNKNOWN=x', 'REMOTE_LOCK=/tmp/a\nREMOTE_LOCK=/tmp/b'):
                path.write_text(value)
                with self.assertRaises(ValueError):
                    module.site_config(path)

    def scenario(self, remote_exit=0, local_exit=0, combined_exit=0, remote_timeout=False, check_remote=False, marker=True, cancel_error=None, local_timeout=False, local_hangs=False, group_survives=False, worker_exit_delay=0, expected_cleanup_timeout=None, cancel_commands=None, queue_fd=None):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            calls = []
            killed = []
            peer_reaped = []
            def fake_git(args, budget, check_cancel):
                if args[0] == 'rev-parse':
                    return 'a' * 40 if 'tree' not in args[1] else 'b' * 40
                return ''
            events = []
            processes = {}
            clock = [0.0]  # virtual time: bounded cleanup waits must not slow the suite
            signalled_at = [None]
            def fake_sleep(seconds):
                clock[0] += seconds
            def fake_killpg(pid, sig):
                killed.append(sig)
                events.append('signal')
                if signalled_at[0] is None:
                    signalled_at[0] = clock[0]
            def local_running():
                return local_timeout and (not killed or (
                    signal.SIGKILL not in killed and (local_hangs or clock[0] - signalled_at[0] < worker_exit_delay)
                ))
            def fake_waitid(idtype, pid, options):
                # Cleanup must observe exit without reaping, so the PGID stays reserved.
                assert options & module.os.WNOWAIT
                process = processes[pid]
                if process.local and local_running():
                    if not killed:
                        clock[0] += 14400
                    return None
                if process.ssh and remote_timeout and not process.waited:
                    process.waited = True
                    clock[0] += 14400
                    return None
                return object()
            def fake_members(pgid):
                # The group outlives its leader only while a descendant ignores TERM.
                return [999] if group_survives and signal.SIGKILL not in killed else []
            def fake_cleanup_command(argv, timeout, budget, **kwargs):
                if argv[:2] == ['docker', 'ps']:
                    return subprocess.CompletedProcess(argv, 0)
                self.assertEqual(timeout, budget.ssh_cancel)
                self.assertEqual(shlex.split(argv[-1])[-1], str(budget.remote_control_wait))
                if cancel_commands is not None:
                    cancel_commands.append(shlex.split(argv[-1]))
                if cancel_error:
                    raise cancel_error
                return subprocess.CompletedProcess(argv, 0)
            test = self
            class Peer:
                def __init__(self, argv, **kwargs):
                    calls.append(argv)
                    self.args = argv
                    self.pid = 123456 + len(calls)
                    processes[self.pid] = self
                    self.returncode = None
                    self.waited = False
                    self.bundle = argv[:3] == ['git', 'bundle', 'create']
                    self.local = argv[0] == "scripts/gate.sh"
                    self.combine = argv[0] == "docker"
                    self.ssh = not (self.bundle or self.combine or self.local)
                    if self.bundle:
                        test.assertEqual(argv[-1], 'HEAD')
                        test.assertTrue(kwargs['start_new_session'])
                        Path(argv[3]).write_bytes(b'bundle')
                        return
                    if self.combine:
                        test.assertIn('-T', argv)
                        test.assertEqual(argv[argv.index('timeout') + 2], str(module.cleanup_budget().combine_run))
                        return
                    budget = module.cleanup_budget()
                    timeout = expected_cleanup_timeout if expected_cleanup_timeout is not None else str(budget.cleanup_timeout)
                    if not self.local:
                        words = shlex.split(argv[-1])
                        assert words[:2] == ["setsid", "--wait"], "SSH must wait for the remote session child"
                        assert f"--kill-after={budget.remote_cleanup_wait}" in words
                        test.assertEqual(words[-6:], [timeout, str(budget.worker_term_wait),
                            str(budget.remote_group_kill), str(budget.remote_teardown),
                            str(budget.remote_sweep), str(budget.remote_sweep_records)])
                        if queue_fd is not None:
                            token = next(Path(word).stem.removeprefix('scopesigma-gate-')
                                         for word in words if word.startswith('/tmp/scopesigma-gate-'))
                            kwargs['stderr'].write(f'GATE SHARD LOCK WAIT {token}\nGATE SHARD LOCK DONE {token}\n'.encode())
                            kwargs['stderr'].flush()
                        assert 'GATE_CLEANUP_TIMEOUT="$cleanup_timeout"' in module.REMOTE, "the remote script must pass it to gate.sh"
                    else:
                        test.assertEqual(kwargs["env"]["GATE_CLEANUP_TIMEOUT"], timeout, "the local worker must receive the cleanup timeout")
                def wait(self, **kwargs):
                    if self.bundle:
                        self.returncode = 0
                    elif self.combine:
                        self.returncode = combined_exit
                    elif self.local:
                        if local_timeout:
                            events.append('reap')
                        self.returncode = local_exit
                    else:
                        peer_reaped.append(True)
                        self.returncode = remote_exit
                    return self.returncode
                def terminate(self):
                    pass
            config = dict(REMOTE_SSH_ALIAS='peer', REMOTE_CHECKOUT='/checkout', REMOTE_WORKTREE_ROOT='/worktrees', REMOTE_LOCK='/tmp/lock', PRIMARY_LABEL='here', REMOTE_LABEL='there')
            # A successful transport supplies a tar stream; extraction/read are stubbed
            # here so this test isolates exit-code propagation from record validation.
            real_read = Path.read_text
            def read(path, *args, **kwargs):
                return ('REMOTE CHECK PASS ' + 'a'*40 + ' ' + 'b'*40 + '\n') if check_remote and marker and path.name == 'transport.log' else '' if check_remote and path.name == 'transport.log' else '0' if path.name == 'transport-exit-code' else 'COMPOSE_PROJECT_NAME=scopesigma-dev-test' if path.name == '.env' else real_read(path, *args, **kwargs)
            with patch.object(module, 'site_config', return_value=config), patch.object(module, 'git_output', side_effect=fake_git), patch.object(module.subprocess, 'Popen', Peer), patch.object(module, 'cleanup_command', side_effect=fake_cleanup_command), patch.object(module.os, 'killpg', side_effect=fake_killpg), patch.object(module.os, 'waitid', side_effect=fake_waitid), patch.object(module, 'group_members', side_effect=fake_members), patch.object(module.time, 'sleep', side_effect=fake_sleep), patch.object(module.time, 'monotonic', side_effect=lambda: clock[0]), patch.object(Path, 'read_text', read), patch('sys.argv', ['runner', '--base', 'a' * 40, '--evidence', str(root)] + (['--check-remote'] if check_remote else [])):
                try:
                    result = module.main()
                finally:
                    if not local_timeout:
                        self.assertEqual(killed, [], 'a group whose leader was already reaped must never be signalled')
                    if local_timeout:
                        self.assertIn(signal.SIGTERM, killed, 'local worker must be terminated even if remote cancellation fails')
                        if local_hangs or group_survives: self.assertIn(signal.SIGKILL, killed)
                        if not local_hangs or signal.SIGKILL in killed:
                            # Reaping releases the PGID: it must follow every group signal.
                            self.assertIn('reap', events)
                            self.assertLess(max(i for i, e in enumerate(events) if e == 'signal'), events.index('reap'))
                        self.assertTrue(peer_reaped, 'SSH peer must still be reaped')
            self.assertEqual(len([c for c in calls if c[0] == 'docker']), 0 if check_remote else 1)
            self.assertFalse(any('gate-status.sh' in str(c) for c in calls))
            transport = json.loads((root / 'transport.json').read_text())
            self.assertEqual(transport['remote']['exitCode'], 124 if remote_timeout or local_timeout else 1 if check_remote and not marker and remote_exit == 0 else remote_exit)
            if local_hangs:
                self.assertIn('local cleanup: worker required KILL; its pipeline session could not be verified', transport['cleanupErrors'])
            elif local_timeout and (group_survives or worker_exit_delay):
                self.assertEqual(transport['cleanupErrors'], [])
            return result

    def test_dry_run_requires_the_exact_remote_acknowledgement(self):
        self.assertEqual(self.scenario(check_remote=True), 0)
        self.assertEqual(self.scenario(check_remote=True, marker=False), 1)

    def test_cancellation_timeout_still_stops_local_and_reaps_peer(self):
        self.assertEqual(self.scenario(local_timeout=True, cancel_error=subprocess.TimeoutExpired('cancel', 60)), 1)

    def test_cancellation_spawn_failure_still_stops_local_and_reaps_peer(self):
        self.assertEqual(self.scenario(local_timeout=True, cancel_error=OSError('cannot spawn cancellation')), 1)

    def test_local_cleanup_escalates_to_kill(self):
        self.assertEqual(self.scenario(local_timeout=True, local_hangs=True), 1)

    def test_worker_grace_covers_cleanup_overshoot_and_scheduling_delay(self):
        with patch.dict(module.os.environ, {'GATE_CLEANUP_TIMEOUT': '3'}):
            # Base timeout + TERM/KILL/removal overshoot + five seconds of scheduler lag.
            self.assertEqual(self.scenario(local_timeout=True, worker_exit_delay=3 + 5 + 1 + 3 + 5), 1)

    def test_descendant_surviving_its_leader_is_killed(self):
        # The leader exits on TERM; a same-group descendant ignoring TERM still gets KILL.
        self.assertEqual(self.scenario(local_timeout=True, group_survives=True), 1)

    def test_reaped_local_group_is_never_signalled_on_remote_timeout(self):
        # The local shard finished; its numeric PGID may since belong to unrelated work.
        self.assertEqual(self.scenario(remote_timeout=True, group_survives=True), 1)

    def test_both_pass(self):
        reader, writer = os.pipe()
        with os.fdopen(reader, 'rb') as events:
            try:
                with patch.dict(os.environ, GATE_SHARD_QUEUE_FD=str(writer)):
                    self.assertEqual(self.scenario(queue_fd=writer), 0)
            finally:
                os.close(writer)
            self.assertEqual(events.read(), b'QR')

    def test_unreachable_remote(self):
        self.assertEqual(self.scenario(remote_exit=255), 1)

    def test_timeout_cancels_and_fails(self):
        self.assertEqual(self.scenario(remote_timeout=True), 1)

    def test_remote_tree_mismatch(self):
        self.assertEqual(self.scenario(remote_exit=42), 1)

    def test_remote_failure(self):
        self.assertEqual(self.scenario(remote_exit=1), 1)

    def test_local_failure(self):
        self.assertEqual(self.scenario(local_exit=1), 1)

    def test_combined_failure(self):
        self.assertEqual(self.scenario(combined_exit=1), 1)


if __name__ == '__main__':
    unittest.main()
