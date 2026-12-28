import { eq } from "drizzle-orm";
import { z } from "zod";
import { ProjectService, type MutationResult } from "@/application/project-service";
import { actorSchema } from "@/application/project-command-schemas";
import type { ProjectMutationOptions } from "@/application/project-lock-timeout";
import { projectSetupCommandSchema } from "@/application/project-setup-schemas";
import { insertVocabulary } from "@/application/vocabulary-writes";
import { ValidationError } from "@/application/errors";
import type { ScopeSigmaDatabase } from "@/db/client";
import { departments, projectDimensions, projectDimensionValues, resourceTypes, tags } from "@/db/schema";
import { normalizeControlledName as normalize } from "@/domain/project-vocabulary";

const inputSchema = projectSetupCommandSchema.omit({ action: true }).extend({ projectId: z.uuid(), actor: actorSchema });
export class ProjectSetupService {
  constructor(readonly database: ScopeSigmaDatabase, private readonly lockOptions?: ProjectMutationOptions) {}
  async add(input: z.input<typeof inputSchema>): Promise<MutationResult> {
    const parsed = inputSchema.parse(input);
    const { values, returnCreatedChoice } = parsed;
    if (returnCreatedChoice && (values.tags.length + values.resourceTypes.length + values.departments.length !== 1
      || values.dimensions.length > 0 || values.dimensionValues.length > 0)) {
      throw new ValidationError("Add exactly one tag, resource type or Department/Expertise to return the created choice.");
    }
    const service = new ProjectService(this.database, this.lockOptions);
    return service.runProjectMutation(parsed, "ADD_PROJECT_VOCABULARY", async (tx, sequence) => {
      const { projectId, changeSetId, actor } = parsed;
      await service.assertOpenChangeSet(tx, projectId, changeSetId);
      const existingTags = await tx.select().from(tags).where(eq(tags.projectId, projectId));
      const existingDimensions = await tx.select().from(projectDimensions).where(eq(projectDimensions.projectId, projectId));
      const existingValues = await tx.select().from(projectDimensionValues).where(eq(projectDimensionValues.projectId, projectId));
      const existingResources = await tx.select().from(resourceTypes).where(eq(resourceTypes.projectId, projectId));
      const existingDepartments = await tx.select().from(departments).where(eq(departments.projectId, projectId));
      const issues: Array<{ path: Array<string | number>; message: string }> = [];
      function check(list: string, index: number, field: string, value: string, seen: Set<string>) {
        const normalized = normalize(value);
        if (seen.has(normalized)) issues.push({ path: ["values", list, index, field], message: `This ${field} already exists in this list or project.` });
        seen.add(normalized);
      }
      const tagNames = new Set(existingTags.map(row => JSON.stringify([normalize(row.category), normalize(row.name)])));
      values.tags.forEach((row, i) => {
        const pair = JSON.stringify([normalize(row.category), normalize(row.name)]);
        if (tagNames.has(pair)) issues.push({ path: ["values", "tags", i, "name"], message: "This tag already exists in this category." });
        tagNames.add(pair);
      });
      for (const [list, existing] of [["dimensions", existingDimensions], ["resourceTypes", existingResources]] as const) {
        for (const field of ["key", "name"] as const) {
          const seen = new Set(existing.map(row => normalize(row[field])));
          values[list].forEach((row, i) => check(list, i, field, row[field], seen));
        }
      }
      const departmentNames = new Set(existingDepartments.map(row => normalize(row.name)));
      values.departments.forEach((row, i) => check("departments", i, "name", row.name, departmentNames));
      const dimensionIds = new Set(existingDimensions.map(row => row.id));
      const references = values.dimensionValues.map((row, i) => {
        if (row.dimensionId !== undefined) {
          if (!dimensionIds.has(row.dimensionId)) issues.push({ path: ["values", "dimensionValues", i, "dimensionId"], message: "Choose a dimension in this project." });
          return row.dimensionId;
        }
        if (row.newDimensionIndex! >= values.dimensions.length) issues.push({ path: ["values", "dimensionValues", i, "newDimensionIndex"], message: "The new dimension is not in this batch." });
        return `new:${row.newDimensionIndex}`;
      });
      for (const field of ["key", "label"] as const) {
        const byDimension = new Map<string, Set<string>>();
        for (const row of existingValues) {
          const seen = byDimension.get(row.dimensionId) ?? new Set<string>();
          seen.add(normalize(row[field])); byDimension.set(row.dimensionId, seen);
        }
        values.dimensionValues.forEach((row, i) => {
          const ref = references[i]!, seen = byDimension.get(ref) ?? new Set<string>();
          check("dimensionValues", i, field, row[field], seen); byDimension.set(ref, seen);
        });
      }
      if (issues.length) throw new ValidationError("Check the highlighted setup entries. Nothing was saved.", { issues });
      const insert = async (definition: Parameters<typeof insertVocabulary>[2]) => {
        const row = await insertVocabulary(tx, projectId, definition);
        await service.recordAuditEvent(tx, { projectId, changeSetId, projectSequence: sequence, actor,
          eventType: row.eventType, subjectType: row.subjectType, subjectId: row.id, subjectRevisionId: null, summaryJson: row.summaryJson });
        return row.id;
      };
      let result = { entityType: "PROJECT", entityId: projectId };
      for (const row of values.tags) {
        const id = await insert({ type: "TAG", values: row });
        if (returnCreatedChoice) result = { entityType: "TAG", entityId: id };
      }
      const newIds: string[] = [];
      for (const row of values.dimensions) newIds.push(await insert({ type: "PROJECT_DIMENSION", values: row }));
      const maxOrders = new Map<string, number>();
      for (const row of existingValues) maxOrders.set(row.dimensionId, Math.max(maxOrders.get(row.dimensionId) ?? -1, row.sortOrder));
      for (const row of values.dimensionValues) {
        const dimensionId = row.dimensionId ?? newIds[row.newDimensionIndex!]!;
        const sortOrder = (maxOrders.get(dimensionId) ?? -1) + 1; maxOrders.set(dimensionId, sortOrder);
        await insert({ type: "PROJECT_DIMENSION_VALUE", values: { dimensionId, key: row.key, label: row.label, sortOrder } });
      }
      let order = Math.max(-1, ...existingResources.map(row => row.sortOrder));
      for (const row of values.resourceTypes) {
        const id = await insert({ type: "RESOURCE_TYPE", values: { ...row, sortOrder: ++order } });
        if (returnCreatedChoice) result = { entityType: "RESOURCE_TYPE", entityId: id };
      }
      let departmentOrder = Math.max(-1, ...existingDepartments.map(row => row.sortOrder));
      for (const row of values.departments) {
        const id = await insert({ type: "DEPARTMENT", values: { name: row.name, sortOrder: ++departmentOrder } });
        if (returnCreatedChoice) result = { entityType: "DEPARTMENT", entityId: id };
      }
      return result;
    });
  }
}
