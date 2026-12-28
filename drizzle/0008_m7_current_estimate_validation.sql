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
    SELECT * INTO current_estimate FROM estimates
      WHERE project_id = NEW.project_id AND id = affected_estimate_id;
    -- The previous joined check had no candidate when an identity did not exist.
    IF NOT FOUND THEN CONTINUE; END IF;
    SELECT id, lifecycle_state, project_sequence INTO current_revision FROM estimate_revisions
      WHERE project_id = NEW.project_id AND id = current_estimate.current_revision_id
        AND estimate_id = current_estimate.id AND scope_item_id = current_estimate.scope_item_id;
    IF current_revision.id IS NULL OR current_revision.lifecycle_state <> current_estimate.lifecycle_state
      OR current_revision.project_sequence > current_sequence THEN
      RAISE EXCEPTION 'estimate current state or active work-package ownership is invalid' USING ERRCODE = '23514';
    END IF;
    IF current_estimate.lifecycle_state = 'ACTIVE' THEN
      SELECT * INTO owner_scope FROM scope_items
        WHERE project_id = NEW.project_id AND id = current_estimate.scope_item_id;
      SELECT node_type INTO owner_revision FROM scope_item_revisions
        WHERE project_id = NEW.project_id AND id = owner_scope.current_revision_id;
      IF owner_scope.lifecycle_state <> 'ACTIVE' OR owner_revision.node_type <> 'WORK_PACKAGE' THEN
        RAISE EXCEPTION 'estimate current state or active work-package ownership is invalid' USING ERRCODE = '23514';
      END IF;
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;
