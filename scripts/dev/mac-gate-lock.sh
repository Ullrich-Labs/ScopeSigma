# Source this file and call mac_gate_lock in the shell that runs the job.
mac_gate_lock() {
  # The kernel holds the lock while fd 9 is open, including after the Perl
  # helper exits. Keep the lease file in place so all jobs lock the same inode.
  exec 9< "$1/lease" || return 1
  /usr/bin/perl -MFcntl=:flock -MErrno=EWOULDBLOCK -e '
    exit 0 if flock(STDIN, LOCK_EX | LOCK_NB);
    exit 75 if $! == EWOULDBLOCK;
    die "Cannot lock Mac gate host: $!\n";
  ' <&9
}
