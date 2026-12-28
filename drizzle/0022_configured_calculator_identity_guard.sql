CREATE OR REPLACE FUNCTION "protect_model_version"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'calculation model versions cannot be deleted' USING ERRCODE = '55000';
  END IF;
  IF NEW.id <> OLD.id OR NEW.family_id <> OLD.family_id OR NEW.version <> OLD.version
    OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'calculation model version identity is immutable' USING ERRCODE = '55000';
  END IF;
  IF OLD.configured_definition_json IS NULL AND
    (NEW.configured_definition_json IS DISTINCT FROM OLD.configured_definition_json OR NEW.draft_revision <> OLD.draft_revision) THEN
    RAISE EXCEPTION 'built-in model identity cannot become a configured calculator' USING ERRCODE = '55000';
  END IF;
  IF OLD.configured_definition_json IS NOT NULL AND NEW.configured_definition_json IS NULL THEN
    RAISE EXCEPTION 'a configured calculator cannot revert to a built-in model' USING ERRCODE = '55000';
  END IF;
  IF OLD.status <> 'DRAFT' THEN
    IF NOT (
      OLD.status = 'PUBLISHED' AND NEW.status = 'RETIRED'
      AND NEW.input_schema_json = OLD.input_schema_json
      AND NEW.component_manifest_json = OLD.component_manifest_json
      AND NEW.rounding_manifest_json = OLD.rounding_manifest_json
      AND NEW.implementation_reference = OLD.implementation_reference
      AND NEW.configured_definition_json IS NOT DISTINCT FROM OLD.configured_definition_json
      AND NEW.draft_revision = OLD.draft_revision
      AND NEW.published_by = OLD.published_by
      AND NEW.published_at = OLD.published_at
    ) THEN
      RAISE EXCEPTION 'published calculation model content is immutable'
        USING ERRCODE = '55000';
    END IF;
  ELSIF NEW.status NOT IN ('DRAFT', 'PUBLISHED') THEN
    RAISE EXCEPTION 'a draft model can only remain draft or be published'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
