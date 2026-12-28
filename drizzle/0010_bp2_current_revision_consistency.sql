-- BP2: current state must point at the latest immutable revision. Never repair history.
-- Lock writers while checking existing rows and installing commit-time guards.
LOCK TABLE scope_items, scope_item_revisions, estimates, estimate_revisions, phases, phase_revisions IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM scope_items entity LEFT JOIN LATERAL (
      SELECT id FROM scope_item_revisions WHERE project_id=entity.project_id AND scope_item_id=entity.id
      ORDER BY project_sequence DESC LIMIT 1
    ) latest ON true
    WHERE latest.id IS NULL OR entity.current_revision_id IS DISTINCT FROM latest.id
  ) THEN
    RAISE EXCEPTION 'BP2 migration refused: scope_items current pointer is not its latest revision; investigate without rewriting history' USING ERRCODE='23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM estimates entity LEFT JOIN LATERAL (
      SELECT id FROM estimate_revisions WHERE project_id=entity.project_id AND estimate_id=entity.id
      ORDER BY project_sequence DESC LIMIT 1
    ) latest ON true
    WHERE latest.id IS NULL OR entity.current_revision_id IS DISTINCT FROM latest.id
  ) THEN
    RAISE EXCEPTION 'BP2 migration refused: estimates current pointer is not its latest revision; investigate without rewriting history' USING ERRCODE='23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM phases entity LEFT JOIN LATERAL (
      SELECT id FROM phase_revisions WHERE project_id=entity.project_id AND phase_id=entity.id
      ORDER BY project_sequence DESC LIMIT 1
    ) latest ON true
    WHERE latest.id IS NULL OR entity.current_revision_id IS DISTINCT FROM latest.id
  ) THEN
    RAISE EXCEPTION 'BP2 migration refused: phases current pointer is not its latest revision; investigate without rewriting history' USING ERRCODE='23514';
  END IF;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION validate_latest_current_revision() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  entity_id uuid;
  pointer_id uuid;
  pointer_sequence bigint;
  has_newer boolean;
BEGIN
  IF TG_TABLE_NAME IN ('scope_items', 'scope_item_revisions') THEN
    IF TG_TABLE_NAME='scope_items' THEN entity_id := NEW.id; ELSE entity_id := NEW.scope_item_id; END IF;
    SELECT current_revision_id INTO pointer_id FROM scope_items
      WHERE project_id=NEW.project_id AND id=entity_id;
    SELECT project_sequence INTO pointer_sequence FROM scope_item_revisions
      WHERE project_id=NEW.project_id AND scope_item_id=entity_id AND id=pointer_id;
    SELECT EXISTS (SELECT 1 FROM scope_item_revisions
      WHERE project_id=NEW.project_id AND scope_item_id=entity_id AND project_sequence>pointer_sequence) INTO has_newer;
  ELSIF TG_TABLE_NAME IN ('estimates', 'estimate_revisions') THEN
    IF TG_TABLE_NAME='estimates' THEN entity_id := NEW.id; ELSE entity_id := NEW.estimate_id; END IF;
    SELECT current_revision_id INTO pointer_id FROM estimates
      WHERE project_id=NEW.project_id AND id=entity_id;
    SELECT project_sequence INTO pointer_sequence FROM estimate_revisions
      WHERE project_id=NEW.project_id AND estimate_id=entity_id AND id=pointer_id;
    SELECT EXISTS (SELECT 1 FROM estimate_revisions
      WHERE project_id=NEW.project_id AND estimate_id=entity_id AND project_sequence>pointer_sequence) INTO has_newer;
  ELSIF TG_TABLE_NAME IN ('phases', 'phase_revisions') THEN
    IF TG_TABLE_NAME='phases' THEN entity_id := NEW.id; ELSE entity_id := NEW.phase_id; END IF;
    SELECT current_revision_id INTO pointer_id FROM phases
      WHERE project_id=NEW.project_id AND id=entity_id;
    SELECT project_sequence INTO pointer_sequence FROM phase_revisions
      WHERE project_id=NEW.project_id AND phase_id=entity_id AND id=pointer_id;
    SELECT EXISTS (SELECT 1 FROM phase_revisions
      WHERE project_id=NEW.project_id AND phase_id=entity_id AND project_sequence>pointer_sequence) INTO has_newer;
  ELSE
    RAISE EXCEPTION 'unsupported latest-revision trigger target';
  END IF;
  IF pointer_sequence IS NULL OR has_newer THEN
    RAISE EXCEPTION 'current pointer must reference the latest revision' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER scope_items_latest_pointer_valid AFTER INSERT OR UPDATE ON scope_items
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_latest_current_revision();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER scope_item_revisions_latest_pointer_valid AFTER INSERT ON scope_item_revisions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_latest_current_revision();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER estimates_latest_pointer_valid AFTER INSERT OR UPDATE ON estimates
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_latest_current_revision();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER estimate_revisions_latest_pointer_valid AFTER INSERT ON estimate_revisions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_latest_current_revision();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER phases_latest_pointer_valid AFTER INSERT OR UPDATE ON phases
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_latest_current_revision();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER phase_revisions_latest_pointer_valid AFTER INSERT ON phase_revisions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_latest_current_revision();
