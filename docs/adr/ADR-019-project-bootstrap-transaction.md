# ADR-019 — Atomic project bootstrap transaction

**Status:** Accepted — 2026-08-27

## Context

The project write protocol requires the project row to be locked before any
project-scoped read. A brand-new project has no row to lock, while project creation
still needs attribution, a Change Set, audit evidence, a sequence, and retry safety.

## Decision

Project creation is the sole bootstrap exception. One `READ COMMITTED` transaction:

1. checks the globally unique request UUID for an earlier committed bootstrap;
2. generates the project and bootstrap identifiers as UUIDv7;
3. inserts the project with `change_sequence = 1`;
4. inserts its bootstrap Change Set at sequence 1;
5. inserts the project-created audit event and committed mutation receipt;
6. commits atomically.

Every subsequent project mutation locks that project row first and follows the normal
write protocol without exception.

## Amendment 2026-12-03 (D-206, #926)

For projects created from scratch, the bootstrap transaction also inserts one
active top-level group and its first immutable revision, with the project name
as the title. The group revision and its creation audit share the bootstrap
Change Set and sequence. The normal bootstrap receipt covers the whole
transaction. The group title is stored on its own revision and can be edited
separately.
Template-based creation keeps the template scope under ADR-101. Projects already
stored keep their existing scope, including the empty-project workflow.

## Consequences

- A failed bootstrap leaves no partial project.
- Replaying the same request returns the existing project and creates nothing else.
- Project request UUIDs are globally unique so a bootstrap retry can be found before a
  project ID is known.
