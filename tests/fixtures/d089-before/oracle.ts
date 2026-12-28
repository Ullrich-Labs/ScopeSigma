import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { ModuleKind, ScriptTarget, transpileModule } from "typescript";
import { bigint, date, integer, jsonb, numeric, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import * as schema from "@/db/schema";
import * as decimals from "@/domain/decimal";
import * as errors from "@/application/errors";
import type { BaselineQueries } from "@/application/baseline-queries";

/** Test-only executable oracle from 74097ef; no dependency on new comparison logic. */
export async function oldBaselineQueries(): Promise<typeof BaselineQueries> {
  const require = createRequire(import.meta.url);
  // The old query selected this table before phase_resolution_mode existed.
  const baselines = pgTable("baselines", {
    id: uuid("id").primaryKey(), projectId: uuid("project_id").notNull(), name: text("name").notNull(),
    versionLabel: text("version_label"), snapshotSequence: bigint("snapshot_sequence", { mode: "number" }).notNull(),
    createdBy: uuid("created_by").notNull(), actorAssurance: schema.actorAssuranceEnum("actor_assurance").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  });
  // Keep the oracle's column selection faithful to pre-0016 vocabulary too.
  const tags = pgTable("tags", { id: uuid("id"), projectId: uuid("project_id"), category: text("category"), name: text("name"), normalizedName: text("normalized_name"), createdAt: timestamp("created_at", { withTimezone: true }) });
  const projectDimensionValues = pgTable("project_dimension_values", { id: uuid("id"), projectId: uuid("project_id"), dimensionId: uuid("dimension_id"), key: text("key"), label: text("label"), sortOrder: integer("sort_order"), createdAt: timestamp("created_at", { withTimezone: true }) });
  const resourceTypes = pgTable("resource_types", { id: uuid("id"), projectId: uuid("project_id"), key: text("key"), name: text("name"), sortOrder: integer("sort_order"), createdAt: timestamp("created_at", { withTimezone: true }) });
  // Keep complete model selections faithful to pre-0019 publication metadata.
  const calculationModelVersions = pgTable("calculation_model_versions", {
    id: uuid("id"), familyId: uuid("family_id"), version: text("version"), status: schema.definitionStatusEnum("status"),
    inputSchemaJson: jsonb("input_schema_json"), componentManifestJson: jsonb("component_manifest_json"), roundingManifestJson: jsonb("rounding_manifest_json"),
    implementationReference: text("implementation_reference"), publishedBy: uuid("published_by"), publishedAt: timestamp("published_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }),
  });
  // Keep scope revision selections faithful to pre-0020 (no actual_effort_hours, D-168).
  const scopeItemRevisions = pgTable("scope_item_revisions", {
    id: uuid("id"), projectId: uuid("project_id"), scopeItemId: uuid("scope_item_id"), revisionNumber: integer("revision_number"),
    projectSequence: bigint("project_sequence", { mode: "number" }), nodeType: schema.scopeNodeTypeEnum("node_type"),
    parentScopeItemId: uuid("parent_scope_item_id"), sortOrder: integer("sort_order"), outlineCode: text("outline_code"), title: text("title"),
    description: text("description"), discipline: text("discipline"), statusCode: text("status_code"),
    lifecycleState: schema.lifecycleStateEnum("lifecycle_state"), retiredReason: schema.retiredReasonEnum("retired_reason"),
    changeSetId: uuid("change_set_id"), createdBy: uuid("created_by"), actorAssurance: schema.actorAssuranceEnum("actor_assurance"),
    createdAt: timestamp("created_at", { withTimezone: true }),
  });
  // The oracle selects exact phase rows from before the lifecycle and milestone fields.
  const phaseRevisions = pgTable("phase_revisions", {
    id: uuid("id"), projectId: uuid("project_id"), phaseId: uuid("phase_id"), revisionNumber: integer("revision_number"),
    projectSequence: bigint("project_sequence", { mode: "number" }), parentPhaseId: uuid("parent_phase_id"),
    externalSource: text("external_source"), externalId: text("external_id"), phaseCode: text("phase_code"),
    name: text("name"), sortOrder: integer("sort_order"), startDate: date("start_date"), finishDate: date("finish_date"),
    workingDurationMinutes: numeric("working_duration_minutes"), calendarName: text("calendar_name"), notes: text("notes"),
    changeSetId: uuid("change_set_id"), createdBy: uuid("created_by"), actorAssurance: schema.actorAssuranceEnum("actor_assurance"),
    createdAt: timestamp("created_at", { withTimezone: true }),
  });
  const modules: Record<string, unknown> = {
    "@/db/schema": { ...schema, baselines, tags, projectDimensionValues, resourceTypes, calculationModelVersions, scopeItemRevisions, phaseRevisions }, "@/domain/decimal": decimals, "@/application/errors": errors,
  };
  for (const [name, alias] of [
    ["aggregate-fte", "@/domain/resources/aggregate-fte"],
    ["compare-baselines", "@/domain/delta/compare-baselines"],
    ["baseline-queries", "queries"],
  ]) {
    const source = await readFile(`tests/fixtures/d089-before/${name}.ts.txt`, "utf8");
    const javascript = transpileModule(source, { compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 } }).outputText;
    const exports: Record<string, unknown> = {};
    // Trusted, checked-in historical source only; never imported/customer input.
    new Function("require", "exports", javascript)((id: string) => modules[id] ?? require(id), exports);
    modules[alias!] = exports;
  }
  return (modules.queries as { BaselineQueries: typeof BaselineQueries }).BaselineQueries;
}
