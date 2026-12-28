# ADR-101 — Copy between projects and template projects

Status: Accepted by the owner on 2026-11-24 (D-192), after the post-presentation grilling session.
Implements F-003 (copy only) and F-004 of the [project plan](../09_PROJECT_PLAN.md#f-003-to-f-008--operator-review-requests-2026-10-30).
Milestone: *Post-pilot 3: Copy and templates*.

## Decision

1. **Copy only.** A group or work package subtree can be copied into another project. Move is not needed and
   is not built.
2. **Content.** The copy creates new stable entities and revisions in the target project, in one Change Set
   under the project write protocol, with no cross-project reference. It carries titles, tags, dimensions,
   estimates (same calculator version, so the same results), phase allocations and resource assignments.
   Retired items are skipped. Each copied item records its source project and item as provenance.
3. **Mapping preview.** Phases and resource types are project-specific and are matched by name in the target.
   A preview lists unmatched ones; the user maps each to an existing target entry or drops it with a warning.
   Nothing is dropped silently, and the preview is rechecked against the target's sequence at commit.
4. **Template projects.** A *template project* is a normal project flagged as a template. Any project Owner
   may flag or unflag their project. Every signed-in user can read template projects; their content is
   maintained by their Owners and Editors as usual. A user can create a new project from a template project
   (including its phases) and insert groups from it with the copy feature.
5. **Template library.** One place lists the top-level groups of all template projects so a user can insert
   one without opening the template. A copy always takes the template's current state; there are no separately
   frozen template versions.
6. **Permissions.** Copying needs read access to the source (a grant, or the source being a template project)
   and Editor or Owner access to the target ([ADR-099](ADR-099-sign-in-and-project-access.md)). In
   unprotected local mode the checks pass as today.

## Consequences

Builds on the existing project-transfer analysis where it fits. Data-integrity change: dual independent review.
