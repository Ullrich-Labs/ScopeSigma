# ADR-013 — Project sequence as consistency boundary

**Status:** Accepted

Every project-scoped mutation increments `projects.change_sequence` in the same locked transaction that writes immutable revisions. Multi-row reports may pin a sequence and resolve latest revisions at or before it. Baseline creation locks the project row first and captures exact current revisions at `snapshot_sequence`.

This prevents torn baselines without requiring event sourcing or serializable isolation.
