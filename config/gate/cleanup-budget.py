"""Seconds used by the gate wrapper and the shard supervisor's cleanup paths."""
from dataclasses import dataclass
import math
import os
import re
import sys


DEFAULT_CLEANUP_TIMEOUT = 30


@dataclass(frozen=True)
class CleanupBudget:
    cleanup_timeout: int

    # Wrapper cleanup: drain a killed bounded call, or stop Compose and make
    # one final removal in case Compose created the container during shutdown.
    bounded_reap = 2
    compose_term = 5
    compose_kill = 1
    container_remove = 3
    # Each evidence copy gets its own allowance, independent of cleanup tuning.
    evidence_copy = 30

    # Retained in the CLI output for existing cleanup-budget consumers.
    shard_session_start = 5
    shard_logger_drain = 5  # Let tee flush after the supervisor closes the FIFO.
    shard_reap_after_kill = 10  # Final bounded reap of the supervisor or logger.

    worker_exit_margin = 10  # Scheduler headroom after the worker's last removal.
    remote_teardown = 25  # Peer project and worktree teardown after its worker exits.
    remote_sweep = 25  # Total deadline before starting the next peer shard.
    remote_sweep_records = 16  # Maximum matching recovery records per sweep.
    ssh_connect = 20  # SSH connection and protocol handshake.
    remote_control_wait = 25  # Wait for the PID file when cancellation races SSH startup.
    ssh_cancel = 60  # One SSH command requests cancellation on the peer.
    local_group_kill = 15  # Shared KILL deadline for the local worker and its group.
    remote_group_kill = 15  # Peer lock wait, sweep, preparation, worker or evidence escalation after TERM.
    local_reap = 5  # Reap the local leader after the group has stopped.
    ssh_reap = 10  # Each wait after escalating the SSH client to TERM, then KILL.
    cancel_poll = 0.2  # Let the supervisor record Popen results without signal exceptions.
    combine_run = 60  # Evidence combiner's normal execution limit.
    combine_remove_window = 10  # Total time for named-container reconciliation.
    combine_settle = 3  # Require this much time with no new container after removal.
    combine_remove_poll = 0.2
    supervisor_exit_margin = 5  # Supervisor bookkeeping after cleanup.

    @property
    def worker_term_wait(self):
        # Interrupted bounded calls skip the Compose loop. The Compose path
        # spends the configured timeout plus TERM, KILL and final removal.
        compose = self.cleanup_timeout + self.compose_term + self.compose_kill + self.container_remove
        bounded = self.bounded_reap + max(self.container_remove, self.cleanup_timeout)
        return max(compose, bounded) + self.worker_exit_margin

    @property
    def remote_cleanup_wait(self):
        # The sweep is interruptible like the other peer phases. Only one
        # phase can be active before the separately bounded final teardown.
        return self.worker_term_wait + self.remote_group_kill + self.remote_teardown

    @property
    def combine_cleanup_wait(self):
        # Kill Compose, reconcile container absence, and reap a timed-out Docker
        # command. Startup reconciliation uses the same window without the Compose reap.
        return self.bounded_reap + self.combine_remove_window + self.bounded_reap

    @property
    def supervisor_cancel_wait(self):
        # These phases are mutually exclusive. During shard execution, SSH
        # cancellation, local cleanup and waiting for the peer run in sequence.
        git = self.bounded_reap  # One preflight or bundle command can be active.
        local = self.worker_term_wait + self.local_group_kill + self.local_reap
        peer = self.remote_cleanup_wait + 2 * self.ssh_reap
        workers = self.ssh_cancel + self.bounded_reap + local + peer
        active_phase = max(workers, git, self.evidence_copy, self.combine_cleanup_wait)
        return math.ceil(self.cancel_poll) + active_phase + self.supervisor_exit_margin


def cleanup_budget():
    value = os.environ.get('GATE_CLEANUP_TIMEOUT') or str(DEFAULT_CLEANUP_TIMEOUT)
    if not re.fullmatch(r'[1-9][0-9]{0,8}', value):
        raise ValueError('GATE_CLEANUP_TIMEOUT must be a positive whole number of seconds (up to 9 digits).')
    return CleanupBudget(int(value))


if __name__ == '__main__':
    try:
        budget = cleanup_budget()
    except ValueError as error:
        print(f'Error: {error}', file=sys.stderr)
        sys.exit(1)
    # Read in this order by scripts/dev/gate.mjs.
    print(budget.cleanup_timeout, budget.bounded_reap, budget.compose_term, budget.compose_kill,
          budget.container_remove, budget.evidence_copy, budget.shard_session_start,
          budget.shard_logger_drain, budget.shard_reap_after_kill, budget.supervisor_cancel_wait)
