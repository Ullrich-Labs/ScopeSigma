ALTER TABLE "legacy_imports" ADD COLUMN "hierarchy_mapping_json" jsonb;--> statement-breakpoint
ALTER TABLE "legacy_imports" ADD COLUMN "hierarchy_mapping_sha256" text;