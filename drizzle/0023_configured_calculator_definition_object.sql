-- #198: a non-NULL configured definition must be a JSON object whose engine is
-- component-build-up-v1. 0019's CHECK let a string, number, array or JSON null
-- definition pass because `->>'engine'` yields SQL NULL and a NULL CHECK passes.
-- Prove first that no stored row violates the tightened rule; fail loudly and
-- never rewrite data.
LOCK TABLE "calculation_model_versions" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
DO $$
DECLARE
  violating bigint;
  sample text;
BEGIN
  SELECT count(*), string_agg(id::text, ', ' ORDER BY id) FILTER (WHERE rn <= 10)
    INTO violating, sample
  FROM (
    SELECT id, row_number() OVER (ORDER BY id) AS rn
    FROM "calculation_model_versions"
    WHERE NOT coalesce(
      (configured_definition_json IS NULL AND draft_revision = 0)
      OR (configured_definition_json IS NOT NULL AND draft_revision > 0
        AND jsonb_typeof(configured_definition_json) = 'object'
        AND coalesce(configured_definition_json->>'engine' = 'component-build-up-v1', false)),
      false)
  ) AS rows_violating;
  IF violating > 0 THEN
    RAISE EXCEPTION '0023 refused: % calculation_model_versions row(s) violate the tightened configured-definition rule (first ids: %); correct them under an owner-approved data change before migrating', violating, sample
      USING ERRCODE = '23514';
  END IF;
END;
$$;--> statement-breakpoint
ALTER TABLE "calculation_model_versions" DROP CONSTRAINT "calculation_model_versions_configured_revision";--> statement-breakpoint
ALTER TABLE "calculation_model_versions" ADD CONSTRAINT "calculation_model_versions_configured_revision" CHECK (("calculation_model_versions"."configured_definition_json" is null and "calculation_model_versions"."draft_revision" = 0) or ("calculation_model_versions"."configured_definition_json" is not null and "calculation_model_versions"."draft_revision" > 0 and jsonb_typeof("calculation_model_versions"."configured_definition_json") = 'object' and coalesce("calculation_model_versions"."configured_definition_json"->>'engine' = 'component-build-up-v1', false)));
