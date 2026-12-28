-- Stale statistics can make project-only scans look cheaper than exact unique lookups.
-- These intentionally non-unique access paths retain exact project/id index conditions
-- for those plans. Existing unique constraints/indexes and every validation condition stay unchanged.
CREATE INDEX "scope_items_exact_identity_index" ON "scope_items" USING btree ("project_id","id");
--> statement-breakpoint
CREATE INDEX "scope_item_revisions_exact_identity_index" ON "scope_item_revisions" USING btree ("project_id","id");
--> statement-breakpoint
CREATE INDEX "estimates_exact_identity_index" ON "estimates" USING btree ("project_id","id");
--> statement-breakpoint
CREATE INDEX "estimate_revisions_exact_identity_index" ON "estimate_revisions" USING btree ("project_id","id");

--> statement-breakpoint
-- Bound primary-key reads before applying unchanged project/ownership predicates.
-- OFFSET 0 prevents underestimated project statistics from widening these lookups.
CREATE OR REPLACE FUNCTION validate_current_scope_state() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  current_revision scope_item_revisions%ROWTYPE;
  current_item scope_items%ROWTYPE;
BEGIN
  SELECT * INTO current_item FROM (SELECT * FROM scope_items WHERE id = NEW.id OFFSET 0) exact_item WHERE project_id = NEW.project_id;
  SELECT * INTO current_revision FROM (SELECT * FROM scope_item_revisions WHERE id = current_item.current_revision_id OFFSET 0) exact_revision
    WHERE project_id = NEW.project_id AND scope_item_id = NEW.id;
  IF current_revision.id IS NULL OR current_revision.lifecycle_state <> current_item.lifecycle_state
    OR current_revision.project_sequence > (SELECT change_sequence FROM projects WHERE id = NEW.project_id) THEN
    RAISE EXCEPTION 'scope current pointer, lifecycle mirror, or sequence is inconsistent' USING ERRCODE = '23514';
  END IF;
  IF current_item.lifecycle_state = 'ACTIVE' AND current_revision.parent_scope_item_id IS NULL AND (
    SELECT count(*) FROM scope_item_revisions revision JOIN LATERAL (SELECT * FROM scope_items WHERE id = revision.scope_item_id OFFSET 0) item
      ON item.project_id = revision.project_id AND item.current_revision_id = revision.id
    WHERE revision.project_id = NEW.project_id AND revision.parent_scope_item_id IS NULL AND item.lifecycle_state = 'ACTIVE'
  ) > 1 THEN
    RAISE EXCEPTION 'a project may have at most one active scope root' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    WITH RECURSIVE walk AS (
      SELECT NEW.id AS scope_item_id, current_revision.parent_scope_item_id AS next_id,
        ARRAY[NEW.id]::uuid[] AS path, false AS is_cycle
      UNION ALL
      SELECT parent.id, revision.parent_scope_item_id, walk.path || parent.id, parent.id = ANY(walk.path)
      FROM walk JOIN LATERAL (SELECT * FROM scope_items WHERE id = walk.next_id OFFSET 0) parent ON parent.project_id = NEW.project_id AND parent.id = walk.next_id
      JOIN LATERAL (SELECT * FROM scope_item_revisions WHERE id = parent.current_revision_id OFFSET 0) revision ON revision.project_id = parent.project_id AND revision.id = parent.current_revision_id
      WHERE walk.next_id IS NOT NULL AND NOT walk.is_cycle
    ) SELECT 1 FROM walk WHERE is_cycle
  ) THEN
    RAISE EXCEPTION 'scope hierarchy cycle detected' USING ERRCODE = '23514';
  END IF;
  IF current_item.lifecycle_state = 'ACTIVE' AND current_revision.parent_scope_item_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM (SELECT * FROM scope_items WHERE id = current_revision.parent_scope_item_id OFFSET 0) parent JOIN LATERAL (SELECT * FROM scope_item_revisions WHERE id = parent.current_revision_id OFFSET 0) revision
      ON revision.project_id = parent.project_id AND revision.id = parent.current_revision_id
    WHERE parent.project_id = NEW.project_id AND parent.id = current_revision.parent_scope_item_id
      AND parent.lifecycle_state = 'ACTIVE' AND revision.node_type = 'GROUP'
  ) THEN
    RAISE EXCEPTION 'an active item must have an active GROUP parent' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM scope_item_revisions revision JOIN LATERAL (SELECT * FROM scope_items WHERE id = revision.scope_item_id OFFSET 0) child
      ON child.project_id = revision.project_id AND child.current_revision_id = revision.id
    WHERE revision.project_id = NEW.project_id AND revision.parent_scope_item_id = NEW.id
      AND (current_revision.node_type = 'WORK_PACKAGE' OR (child.lifecycle_state = 'ACTIVE' AND current_item.lifecycle_state <> 'ACTIVE'))
  ) THEN
    RAISE EXCEPTION 'a WORK_PACKAGE must remain a leaf and an active child must have an active GROUP parent' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

--> statement-breakpoint
-- Preserve deferred ownership semantics without statistics-sensitive join products.
-- Every read after candidate enumeration is an exact stable/revision identity lookup.
CREATE OR REPLACE FUNCTION validate_current_estimate_state() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  affected_estimate_ids uuid[];
  affected_estimate_id uuid;
  current_estimate estimates%ROWTYPE;
  current_revision record;
  owner_scope scope_items%ROWTYPE;
  owner_revision record;
  current_sequence bigint;
BEGIN
  IF TG_TABLE_NAME = 'estimates' THEN
    affected_estimate_ids := ARRAY[NEW.id];
  ELSE
    SELECT array_agg(id) INTO affected_estimate_ids FROM estimates
      WHERE project_id = NEW.project_id AND scope_item_id = NEW.id;
  END IF;
  SELECT change_sequence INTO current_sequence FROM projects WHERE id = NEW.project_id;
  FOREACH affected_estimate_id IN ARRAY coalesce(affected_estimate_ids, ARRAY[]::uuid[]) LOOP
    SELECT * INTO current_estimate FROM (SELECT * FROM estimates WHERE id = affected_estimate_id OFFSET 0) exact_row
      WHERE project_id = NEW.project_id;
    -- The previous joined check had no candidate when an identity did not exist.
    IF NOT FOUND THEN CONTINUE; END IF;
    SELECT id, lifecycle_state, project_sequence INTO current_revision FROM (SELECT * FROM estimate_revisions WHERE id = current_estimate.current_revision_id OFFSET 0) exact_row
      WHERE project_id = NEW.project_id
        AND estimate_id = current_estimate.id AND scope_item_id = current_estimate.scope_item_id;
    IF current_revision.id IS NULL OR current_revision.lifecycle_state <> current_estimate.lifecycle_state
      OR current_revision.project_sequence > current_sequence THEN
      RAISE EXCEPTION 'estimate current state or active work-package ownership is invalid' USING ERRCODE = '23514';
    END IF;
    IF current_estimate.lifecycle_state = 'ACTIVE' THEN
      SELECT * INTO owner_scope FROM (SELECT * FROM scope_items WHERE id = current_estimate.scope_item_id OFFSET 0) exact_row
      WHERE project_id = NEW.project_id;
      SELECT node_type INTO owner_revision FROM (SELECT * FROM scope_item_revisions WHERE id = owner_scope.current_revision_id OFFSET 0) exact_row
      WHERE project_id = NEW.project_id;
      IF owner_scope.lifecycle_state <> 'ACTIVE' OR owner_revision.node_type <> 'WORK_PACKAGE' THEN
        RAISE EXCEPTION 'estimate current state or active work-package ownership is invalid' USING ERRCODE = '23514';
      END IF;
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;

--> statement-breakpoint
CREATE OR REPLACE FUNCTION validate_latest_current_revision() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  entity_id uuid;
  pointer_id uuid;
  latest_id uuid;
BEGIN
  IF TG_TABLE_NAME IN ('scope_items', 'scope_item_revisions') THEN
    IF TG_TABLE_NAME='scope_items' THEN entity_id := NEW.id; ELSE entity_id := NEW.scope_item_id; END IF;
    -- The existing entity/sequence key supports one backward read, avoiding
    -- separate pointer-revision and newer-revision plans for every deferred event.
    SELECT entity.current_revision_id, (
      SELECT id FROM scope_item_revisions WHERE project_id=NEW.project_id AND scope_item_id=entity_id
      ORDER BY project_sequence DESC LIMIT 1
    ) INTO pointer_id, latest_id
    FROM (SELECT project_id, current_revision_id FROM scope_items WHERE id=entity_id OFFSET 0) entity
    WHERE entity.project_id=NEW.project_id;
  ELSIF TG_TABLE_NAME IN ('estimates', 'estimate_revisions') THEN
    IF TG_TABLE_NAME='estimates' THEN entity_id := NEW.id; ELSE entity_id := NEW.estimate_id; END IF;
    -- The existing entity/sequence key supports one backward read, avoiding
    -- separate pointer-revision and newer-revision plans for every deferred event.
    SELECT entity.current_revision_id, (
      SELECT id FROM estimate_revisions WHERE project_id=NEW.project_id AND estimate_id=entity_id
      ORDER BY project_sequence DESC LIMIT 1
    ) INTO pointer_id, latest_id
    FROM (SELECT project_id, current_revision_id FROM estimates WHERE id=entity_id OFFSET 0) entity
    WHERE entity.project_id=NEW.project_id;
  ELSIF TG_TABLE_NAME IN ('phases', 'phase_revisions') THEN
    IF TG_TABLE_NAME='phases' THEN entity_id := NEW.id; ELSE entity_id := NEW.phase_id; END IF;
    -- The existing entity/sequence key supports one backward read, avoiding
    -- separate pointer-revision and newer-revision plans for every deferred event.
    SELECT entity.current_revision_id, (
      SELECT id FROM phase_revisions WHERE project_id=NEW.project_id AND phase_id=entity_id
      ORDER BY project_sequence DESC LIMIT 1
    ) INTO pointer_id, latest_id
    FROM (SELECT project_id, current_revision_id FROM phases WHERE id=entity_id OFFSET 0) entity
    WHERE entity.project_id=NEW.project_id;
  ELSE
    RAISE EXCEPTION 'unsupported latest-revision trigger target';
  END IF;
  IF latest_id IS NULL OR pointer_id IS DISTINCT FROM latest_id THEN
    RAISE EXCEPTION 'current pointer must reference the latest revision' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- Apply the same exact-ID boundary to pending-owner association checks.
CREATE OR REPLACE FUNCTION "guard_pending_owned_insert"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE pending boolean;
BEGIN
  IF TG_ARGV[0] = 'SCOPE' THEN
    SELECT revision.project_sequence = project.change_sequence + 1 INTO pending
    FROM (SELECT * FROM scope_item_revisions WHERE id = NEW.scope_item_revision_id OFFSET 0) revision
    JOIN projects project ON project.id = revision.project_id
    WHERE revision.project_id = NEW.project_id;
  ELSIF TG_ARGV[0] = 'ESTIMATE' THEN
    SELECT revision.project_sequence = project.change_sequence + 1 INTO pending
    FROM (SELECT * FROM estimate_revisions WHERE id = NEW.estimate_revision_id OFFSET 0) revision
    JOIN projects project ON project.id = revision.project_id
    WHERE revision.project_id = NEW.project_id;
  ELSIF TG_ARGV[0] = 'IMPORT_ROW' THEN
    SELECT import.committed_sequence = project.change_sequence + 1 INTO pending
    FROM (SELECT * FROM legacy_imports WHERE id = NEW.import_id OFFSET 0) import
    JOIN projects project ON project.id = import.project_id
    WHERE import.project_id = NEW.project_id;
  ELSIF TG_ARGV[0] = 'IMPORT_MAPPING' THEN
    SELECT import.committed_sequence = project.change_sequence + 1 INTO pending
    FROM (SELECT * FROM legacy_imports WHERE id = NEW.created_import_id OFFSET 0) import
    JOIN projects project ON project.id = import.project_id
    WHERE import.project_id = NEW.project_id;
  END IF;
  IF pending IS DISTINCT FROM true THEN
    RAISE EXCEPTION '% cannot acquire associations after its owning revision/import commits', TG_TABLE_NAME
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
