# Reports

Historical records now live in logs/. The exact path mapping is
MOVED.tsv; dropped artifacts remain in Git history at `28d2fed`.

Runtime writers still use `reports/<milestone>/` and ignored `reports/private/`.
New delivery, review, operation and deployment records go to `logs/`, never to a
recreated `reports/delivery/`: see New records (D-157).
Raw evidence stays in the ignored `reports/private/` or `~/scopesigma-evidence/`.
No verification, backup, recovery, deployment or gate output path changed.

The committed `m3/user-acceptance.json` records the product acceptance decision and
is read by the M3 report generator. Source-derived project evidence is not distributed.
The optional restored-project performance procedure requires a separately supplied
private reference at `reports/private/m5-source/real-project-verification.json`.
Generated manifests are recreated by verification runs.

To inspect a dropped file without restoring it to the tree:
`git show 28d2fed:reports/path/to/file > /tmp/file`.
The earlier cleanup archive is still tagged `archive/pre-cleanup-2026-11`.
