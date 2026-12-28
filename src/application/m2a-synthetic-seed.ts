import { reviseSyntheticRoot } from "./synthetic-root";
import type { ScopeSigmaDatabase } from "@/db/client";
import { HierarchyQueries } from "@/application/hierarchy-queries";
import { ProjectService } from "@/application/project-service";
import { newUuidV7 } from "@/shared/uuid";

export interface M2AProofSeed {
  actorUserId: string;
  projectAId: string;
  projectBId: string;
  initialSequence: number;
  finalSequence: number;
  movedWorkPackageId: string;
  retiredWorkPackageId: string;
  featureTagId: string;
  machineValueId: string;
}

export async function seedM2AProof(database: ScopeSigmaDatabase): Promise<M2AProofSeed> {
  const service = new ProjectService(database);
  const queries = new HierarchyQueries(database);
  const { userId } = await service.ensureLocalUser({
    externalKey: "m2a-proof-actor",
    name: "M2A synthetic proof actor",
  });
  const actor = { userId, assurance: "LOCAL_UNVERIFIED" as const };

  const projectA = await service.createProject({
    requestId: newUuidV7(),
    code: "SYNTHETIC-M2A-A",
    name: "Synthetic hierarchy proof A",
    actor,
  });
  const projectB = await service.createProject({
    requestId: newUuidV7(),
    code: "SYNTHETIC-M2A-B",
    name: "Synthetic isolation proof B",
    actor,
  });

  const setup = await service.createChangeSet({
    projectId: projectA.projectId,
    requestId: newUuidV7(),
    actor,
    code: "SYNTHETIC-SETUP",
    reasonCode: "OTHER",
    internalReason: "Create deterministic M2A proof hierarchy",
    sourceType: "SYSTEM",
  });
  const featureTag = await service.createTag({
    projectId: projectA.projectId,
    requestId: newUuidV7(),
    changeSetId: setup.entityId,
    actor,
    category: "FEATURE",
    name: "Synthetic Option A",
  });
  const machineDimension = await service.createDimension({
    projectId: projectA.projectId,
    requestId: newUuidV7(),
    changeSetId: setup.entityId,
    actor,
    key: "MACHINE",
    name: "Machine",
    isMultiValue: false,
  });
  const machineValue = await service.createDimensionValue({
    projectId: projectA.projectId,
    requestId: newUuidV7(),
    changeSetId: setup.entityId,
    actor,
    dimensionId: machineDimension.entityId,
    key: "M1",
    label: "Machine 1",
    sortOrder: 0,
  });

  const createGroup = async (title: string, parentScopeItemId: string | null, sortOrder: number) =>
    service.createGroup({
      projectId: projectA.projectId,
      requestId: newUuidV7(),
      changeSetId: setup.entityId,
      actor,
      parentScopeItemId,
      sortOrder,
      title,
      tagIds: [],
      dimensionValueIds: [],
    });

  const root = await reviseSyntheticRoot(service, {
    projectId: projectA.projectId, requestId: newUuidV7(), changeSetId: setup.entityId, actor,
    patch: { title: "Project Root" },
  });
  const level2 = await createGroup("Area", root.entityId, 0);
  const level3 = await createGroup("System", level2.entityId, 0);
  const level4 = await createGroup("Module", level3.entityId, 0);
  const level5 = await createGroup("Original Work Group", level4.entityId, 0);
  const targetLevel5 = await createGroup("Target Work Group", level4.entityId, 1);
  const movedWorkPackage = await service.createWorkPackage({
    projectId: projectA.projectId,
    requestId: newUuidV7(),
    changeSetId: setup.entityId,
    actor,
    parentScopeItemId: level5.entityId,
    sortOrder: 0,
    outlineCode: "1.1.1.1.1.1",
    title: "Original synthetic package",
    tagIds: [],
    dimensionValueIds: [machineValue.entityId],
  });
  const retiredWorkPackage = await service.createWorkPackage({
    projectId: projectA.projectId,
    requestId: newUuidV7(),
    changeSetId: setup.entityId,
    actor,
    parentScopeItemId: level5.entityId,
    sortOrder: 1,
    outlineCode: "1.1.1.1.1.2",
    title: "Synthetic package to retire",
    tagIds: [],
    dimensionValueIds: [],
  });
  const initialSequence = (await queries.current(projectA.projectId)).sequence;

  const change = await service.createChangeSet({
    projectId: projectA.projectId,
    requestId: newUuidV7(),
    actor,
    code: "SYNTHETIC-CHANGE",
    reasonCode: "STRUCTURAL_REORGANISATION",
    internalReason: "Prove move, rename, renumber, tag carry-forward, and retirement",
    sourceType: "SYSTEM",
  });
  const beforeChange = await queries.current(projectA.projectId, { includeRetired: true });
  const movedBefore = beforeChange.items.find(
    (item) => item.scopeItemId === movedWorkPackage.entityId,
  );
  const retiredBefore = beforeChange.items.find(
    (item) => item.scopeItemId === retiredWorkPackage.entityId,
  );
  if (!movedBefore || !retiredBefore) {
    throw new Error("Synthetic proof work packages were not found.");
  }

  await service.reviseScopeItem({
    projectId: projectA.projectId,
    requestId: newUuidV7(),
    changeSetId: change.entityId,
    actor,
    scopeItemId: movedWorkPackage.entityId,
    baseRevisionId: movedBefore.revisionId,
    patch: {
      parentScopeItemId: targetLevel5.entityId,
      sortOrder: 0,
      outlineCode: "1.1.1.1.2.1",
      title: "Moved and renamed synthetic package",
      tagIds: [featureTag.entityId],
    },
  });
  await service.retireScopeSubtree({
    projectId: projectA.projectId,
    requestId: newUuidV7(),
    changeSetId: change.entityId,
    actor,
    rootScopeItemId: retiredWorkPackage.entityId,
    baseRevisionIds: { [retiredWorkPackage.entityId]: retiredBefore.revisionId },
    retiredReason: "SCOPE_REMOVED",
  });
  const finalSequence = (await queries.current(projectA.projectId, { includeRetired: true })).sequence;

  const setupB = await service.createChangeSet({
    projectId: projectB.projectId,
    requestId: newUuidV7(),
    actor,
    code: "SYNTHETIC-B",
    reasonCode: "OTHER",
    internalReason: "Create independent project isolation proof",
    sourceType: "SYSTEM",
  });
  const rootB = await reviseSyntheticRoot(service, {
    projectId: projectB.projectId, requestId: newUuidV7(), changeSetId: setupB.entityId, actor,
    patch: { title: "Independent Project Root" },
  });
  await service.createWorkPackage({
    projectId: projectB.projectId,
    requestId: newUuidV7(),
    changeSetId: setupB.entityId,
    actor,
    parentScopeItemId: rootB.entityId,
    sortOrder: 0,
    title: "Independent work package",
    tagIds: [],
    dimensionValueIds: [],
  });

  return {
    actorUserId: userId,
    projectAId: projectA.projectId,
    projectBId: projectB.projectId,
    initialSequence,
    finalSequence,
    movedWorkPackageId: movedWorkPackage.entityId,
    retiredWorkPackageId: retiredWorkPackage.entityId,
    featureTagId: featureTag.entityId,
    machineValueId: machineValue.entityId,
  };
}
