# ADR-002 — Stable UUID identity and immutable revisions

**Status:** Accepted

Stable entities and revisions use UUIDv7. Human-readable outline codes, names, and paths are never identities. Parent, order, code, title, lifecycle, tags, dimensions, and calculation state are represented by immutable revisions.

This allows ScopeDelta to distinguish a move, rename, and renumber from deletion/recreation.
