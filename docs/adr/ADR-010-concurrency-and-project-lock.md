# ADR-010 — Serialized project commits and stale-edit detection

**Status:** Accepted

Every project mutation runs at `READ COMMITTED` and locks the project row first. Commits within one project are serialized. Each mutation consumes one project sequence and creates at most one revision per stable entity.

The client submits base revision IDs; stale state returns HTTP 409. A request UUID provides idempotent retry. Automatic merge is deferred.
