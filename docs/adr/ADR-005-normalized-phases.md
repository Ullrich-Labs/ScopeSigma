# ADR-005 — Normalized phases and explicit allocations

**Status:** Accepted; working resolution partially superseded by [ADR-045](ADR-045-phase-allocations-follow-current-phase-revision.md).

Phases are stable entities with immutable revisions. Phase allocations are records owned by an estimate revision and pin exact phase revisions. Saved pins are immutable provenance. Working state resolves stable phase IDs at its read sequence; new baselines freeze captured phase membership and old baselines retain saved-pin semantics. Store both source basis (`HOURS` or evidence-required `PERCENT`) and resolved hours.

V0 supports manual phases and deterministic fixture/script import. Phase retirement was deferred here and subsequently approved in [ADR-112](ADR-112-phase-retirement-and-milestones.md). Automatic reallocation, direct MPP parsing and guided MS Project import remain deferred.
