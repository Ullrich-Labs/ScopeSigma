import type { ScopeSigmaDatabase } from "../../src/db/client";
import { ProjectService } from "../../src/application/project-service";
import { createEstimateSchema, type CreateEstimateInput } from "../../src/application/planning-command-schemas";
import { estimateValuesFromCalculation } from "../../src/application/managed-calculation";
import { calculateVersionedModel } from "../../src/domain/calculators/registry";
import { estimateComponents, estimateRevisionLookupVersions, estimateRevisions, estimates } from "../../src/db/schema";
import { newUuidV7 } from "../../src/shared/uuid";

/** Insert historical evidence directly, including its original CREATE_ESTIMATE receipt.
 * Never relax the public API guard or rewrite an immutable revision to seed a test.
 */
export async function seedLegacyBypass(database: ScopeSigmaDatabase, input: Pick<CreateEstimateInput,
  "projectId" | "requestId" | "changeSetId" | "actor" | "scopeItemId" | "modelVersionId" | "lookupSetVersionIds">) {
  const calculation = calculateVersionedModel("legacy_psp", "260722-v2", {
    workPackageType: "", sizeOrDirectHours: "Q", commercialMode: "EFFORT_DRIVEN",
  });
  const command = createEstimateSchema.parse({ ...input, ...estimateValuesFromCalculation(calculation), allocations: [] });
  const receipt = await new ProjectService(database).runProjectMutation(command, "CREATE_ESTIMATE", async (tx, sequence) => {
    const id = newUuidV7(), revisionId = newUuidV7();
    await tx.insert(estimates).values({ id, projectId: input.projectId, scopeItemId: input.scopeItemId, currentRevisionId: revisionId, lifecycleState: "ACTIVE" });
    await tx.insert(estimateRevisions).values({ id: revisionId, projectId: input.projectId, scopeItemId: input.scopeItemId,
      estimateId: id, revisionNumber: 1, projectSequence: sequence, modelVersionId: input.modelVersionId,
      ...estimateValuesFromCalculation(calculation), lifecycleState: "ACTIVE", retiredReason: null,
      changeSetId: input.changeSetId, createdBy: input.actor.userId, actorAssurance: input.actor.assurance });
    await tx.insert(estimateRevisionLookupVersions).values(input.lookupSetVersionIds.map(lookupSetVersionId => ({ projectId: input.projectId, estimateRevisionId: revisionId, lookupSetVersionId })));
    await tx.insert(estimateComponents).values(calculation.components.map(component => ({ id: newUuidV7(), projectId: input.projectId, estimateRevisionId: revisionId, ...component })));
    return { entityType: "ESTIMATE", entityId: id };
  });
  return { command, receipt, calculation };
}
