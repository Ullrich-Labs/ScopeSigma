CREATE INDEX "scope_item_revisions_parent_index" ON "scope_item_revisions" USING btree ("project_id","parent_scope_item_id");
--> statement-breakpoint
-- Preserve deferred final-state checks, anchored to the affected stable row.
-- Each changed row is checked; no transaction cache or caller-controlled bypass.
CREATE OR REPLACE FUNCTION validate_current_scope_state() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  current_revision scope_item_revisions%ROWTYPE;
  current_item scope_items%ROWTYPE;
BEGIN
  SELECT * INTO current_item FROM scope_items WHERE project_id = NEW.project_id AND id = NEW.id;
  SELECT * INTO current_revision FROM scope_item_revisions
    WHERE project_id = NEW.project_id AND id = current_item.current_revision_id AND scope_item_id = NEW.id;
  IF current_revision.id IS NULL OR current_revision.lifecycle_state <> current_item.lifecycle_state
    OR current_revision.project_sequence > (SELECT change_sequence FROM projects WHERE id = NEW.project_id) THEN
    RAISE EXCEPTION 'scope current pointer, lifecycle mirror, or sequence is inconsistent' USING ERRCODE = '23514';
  END IF;
  IF current_item.lifecycle_state = 'ACTIVE' AND current_revision.parent_scope_item_id IS NULL AND (
    SELECT count(*) FROM scope_item_revisions revision JOIN scope_items item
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
      FROM walk JOIN scope_items parent ON parent.project_id = NEW.project_id AND parent.id = walk.next_id
      JOIN scope_item_revisions revision ON revision.project_id = parent.project_id AND revision.id = parent.current_revision_id
      WHERE walk.next_id IS NOT NULL AND NOT walk.is_cycle
    ) SELECT 1 FROM walk WHERE is_cycle
  ) THEN
    RAISE EXCEPTION 'scope hierarchy cycle detected' USING ERRCODE = '23514';
  END IF;
  IF current_item.lifecycle_state = 'ACTIVE' AND current_revision.parent_scope_item_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM scope_items parent JOIN scope_item_revisions revision
      ON revision.project_id = parent.project_id AND revision.id = parent.current_revision_id
    WHERE parent.project_id = NEW.project_id AND parent.id = current_revision.parent_scope_item_id
      AND parent.lifecycle_state = 'ACTIVE' AND revision.node_type = 'GROUP'
  ) THEN
    RAISE EXCEPTION 'an active item must have an active GROUP parent' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM scope_item_revisions revision JOIN scope_items child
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
CREATE OR REPLACE FUNCTION validate_current_estimate_state() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM estimates estimate
    LEFT JOIN estimate_revisions revision ON revision.project_id = estimate.project_id AND revision.estimate_id = estimate.id
      AND revision.id = estimate.current_revision_id AND revision.scope_item_id = estimate.scope_item_id
    LEFT JOIN scope_items scope ON scope.project_id = estimate.project_id AND scope.id = estimate.scope_item_id
    LEFT JOIN scope_item_revisions scope_revision ON scope_revision.project_id = scope.project_id AND scope_revision.id = scope.current_revision_id
    WHERE estimate.project_id = NEW.project_id
      AND ((TG_TABLE_NAME = 'estimates' AND estimate.id = NEW.id) OR (TG_TABLE_NAME = 'scope_items' AND estimate.scope_item_id = NEW.id))
      AND (revision.id IS NULL OR revision.lifecycle_state <> estimate.lifecycle_state
        OR revision.project_sequence > (SELECT change_sequence FROM projects WHERE id = NEW.project_id)
        OR (estimate.lifecycle_state = 'ACTIVE' AND (scope.lifecycle_state <> 'ACTIVE' OR scope_revision.node_type <> 'WORK_PACKAGE')))
  ) THEN
    RAISE EXCEPTION 'estimate current state or active work-package ownership is invalid' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION validate_current_phase_state() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE current_revision phase_revisions%ROWTYPE;
BEGIN
  SELECT revision.* INTO current_revision FROM phases phase JOIN phase_revisions revision
    ON revision.project_id = phase.project_id AND revision.phase_id = phase.id AND revision.id = phase.current_revision_id
    WHERE phase.project_id = NEW.project_id AND phase.id = NEW.id;
  IF current_revision.id IS NULL OR current_revision.project_sequence > (SELECT change_sequence FROM projects WHERE id = NEW.project_id) THEN
    RAISE EXCEPTION 'phase current pointer or sequence is inconsistent' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    WITH RECURSIVE walk AS (
      SELECT NEW.id AS phase_id, current_revision.parent_phase_id AS next_id, ARRAY[NEW.id]::uuid[] AS path, false AS is_cycle
      UNION ALL
      SELECT parent.id, revision.parent_phase_id, walk.path || parent.id, parent.id = ANY(walk.path)
      FROM walk JOIN phases parent ON parent.project_id = NEW.project_id AND parent.id = walk.next_id
      JOIN phase_revisions revision ON revision.project_id = parent.project_id AND revision.id = parent.current_revision_id
      WHERE walk.next_id IS NOT NULL AND NOT walk.is_cycle
    ) SELECT 1 FROM walk WHERE is_cycle
  ) THEN
    RAISE EXCEPTION 'phase hierarchy cycle detected' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
