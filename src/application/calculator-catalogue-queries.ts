import { and, count, desc, eq } from "drizzle-orm";
import { NotFoundError } from "@/application/errors";
import { admittedManagedLookups, managedModelAdmission } from "@/application/legacy-definitions";
import type { CalculatorCatalogue } from "@/contracts/calculator-catalogue";
import type { ScopeSigmaDatabase } from "@/db/client";
import { calculationModelFamilies, calculationModelVersions, estimateRevisionLookupVersions, estimateRevisions,
  estimates, lookupEntries, lookupSets, lookupSetVersions, projects, scopeItems, users } from "@/db/schema";
import { isMaintained, managedLookups } from "@/domain/calculators/registry";

export class CalculatorCatalogueQueries {
  constructor(readonly database: ScopeSigmaDatabase) {}

  async snapshot(projectId: string): Promise<CalculatorCatalogue> {
    // Definitions can change publication state independently of the project sequence.
    // Pin all definitions, admission checks and current pointers to one read-only MVCC snapshot.
    return this.database.transaction(async tx => {
      const [project] = await tx.select({ id: projects.id, code: projects.code, name: projects.name, hidden: projects.hidden,
        status: projects.status, changeSequence: projects.changeSequence }).from(projects).where(eq(projects.id, projectId));
      if (!project) throw new NotFoundError("Project was not found.", { projectId });
      // Preserve display order by family or set name, then version descending, then ID.
      const modelRows = await tx.select({ model: calculationModelVersions, family: calculationModelFamilies, author: users.name })
        .from(calculationModelVersions).innerJoin(calculationModelFamilies, eq(calculationModelFamilies.id, calculationModelVersions.familyId))
        .leftJoin(users, eq(users.id, calculationModelVersions.publishedBy))
        .orderBy(calculationModelFamilies.name, desc(calculationModelVersions.version), calculationModelVersions.id);
      const lookupRows = await tx.select({ version: lookupSetVersions, set: lookupSets, author: users.name })
        .from(lookupSetVersions).innerJoin(lookupSets, eq(lookupSets.id, lookupSetVersions.lookupSetId))
        .leftJoin(users, eq(users.id, lookupSetVersions.publishedBy))
        .orderBy(lookupSets.name, desc(lookupSetVersions.version), lookupSetVersions.id);
      // Entry keys are unique within a lookup version and break sort-order ties.
      const entryRows = await tx.select().from(lookupEntries).orderBy(lookupEntries.sortOrder, lookupEntries.key);
      const offeredLookups = await admittedManagedLookups(tx, lookupRows.filter(row => row.version.status === "PUBLISHED")
        .map(row => ({ id: row.version.id, key: row.set.key })));
      // Current active estimate on a non-retired work package, exactly as the Scope workspace.
      const usage = await tx.select({ modelId: estimateRevisions.modelVersionId, total: count() }).from(estimates)
        .innerJoin(estimateRevisions, and(eq(estimateRevisions.projectId, estimates.projectId), eq(estimateRevisions.id, estimates.currentRevisionId)))
        .innerJoin(scopeItems, and(eq(scopeItems.projectId, estimates.projectId), eq(scopeItems.id, estimates.scopeItemId)))
        .where(and(eq(estimates.projectId, projectId), eq(estimateRevisions.lifecycleState, "ACTIVE"), eq(scopeItems.lifecycleState, "ACTIVE")))
        .groupBy(estimateRevisions.modelVersionId);
      // No definition-to-lookup FK exists. Stored pins are evidence for historical/custom
      // versions; known legacy implementations also declare the two v1 lookup artifacts.
      const pins = await tx.selectDistinct({ modelId: estimateRevisions.modelVersionId, lookupId: estimateRevisionLookupVersions.lookupSetVersionId })
        .from(estimateRevisionLookupVersions).innerJoin(estimateRevisions, and(eq(estimateRevisions.projectId, estimateRevisionLookupVersions.projectId),
          eq(estimateRevisions.id, estimateRevisionLookupVersions.estimateRevisionId)));
      const models: CalculatorCatalogue["models"] = [];
      for (const { model, family, author } of modelRows) {
        const knownLegacy = family.key === "legacy_psp" && isMaintained(family.key, model.version)
          && model.implementationReference === `src/domain/calculators/versions/${model.version}/legacy-psp.ts`;
        const lookupIds = new Set(pins.filter(pin => pin.modelId === model.id).map(pin => pin.lookupId));
        const pinned = lookupIds.size > 0;
        if (knownLegacy) for (const row of lookupRows) {
          const definition = managedLookups[row.set.key as keyof typeof managedLookups];
          if (definition && row.version.version === definition.version) lookupIds.add(row.version.id);
        }
        const knownWithoutLookups = ["direct_hours", "pert", "service", "admin_duration"].includes(family.key) && isMaintained(family.key, model.version)
          && model.implementationReference === `src/domain/calculators/versions/${model.version}/${family.key.replaceAll("_", "-")}.ts`;
        models.push({ configuredDefinition: model.configuredDefinitionJson ?? undefined, id: model.id, familyKey: family.key, name: model.configuredDefinitionJson?.name ?? family.name, version: model.version, status: model.status,
          offeredForNewEstimates: (await managedModelAdmission(tx, model.id, family.key, offeredLookups)).offered,
          usedByCurrentEstimates: usage.find(row => row.modelId === model.id)?.total ?? 0,
          publishedBy: author, publishedAt: model.publishedAt?.toISOString() ?? null,
          implementationReference: model.implementationReference, inputSchemaJson: model.inputSchemaJson,
          componentManifestJson: model.componentManifestJson, roundingManifestJson: model.roundingManifestJson,
          // Sort the merged IDs lexicographically so neither source can dictate response order.
          lookupSetVersionIds: [...lookupIds].sort(),
          lookupAssociationBasis: knownLegacy ? (pinned ? "Lookup versions referenced by the maintained implementation and by stored estimates (all projects)."
              : "Lookup versions referenced by the maintained implementation.")
            : pinned ? "Lookup versions recorded by stored estimates (all projects); definitions do not declare lookup dependencies."
            : knownWithoutLookups ? "" : "No lookup dependencies are declared or recorded for this version." });
      }
      return { project, sequence: project.changeSequence, models,
        lookups: lookupRows.map(({ version, set, author }) => ({ id: version.id, key: set.key, name: set.name, version: version.version,
          status: version.status, publishedBy: author, publishedAt: version.publishedAt?.toISOString() ?? null,
          entries: entryRows.filter(entry => entry.lookupSetVersionId === version.id).map(({ key, inputJson, outputJson, sortOrder }) => ({ key, inputJson, outputJson, sortOrder })) })) };
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
  }
}
