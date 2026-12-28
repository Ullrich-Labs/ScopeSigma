import { reviseSyntheticRoot } from "../../src/application/synthetic-root";
import { seedLegacyBypassWorkspace } from "../helpers/legacy-bypass-workspace";
import type { ScopeSigmaDatabase } from "@/db/client";
import { seedExampleWorkspace } from "@/application/synthetic-workspace";
import { seedCalculationReviewWorkspace } from "@/application/synthetic-review-workspace";
import { seedBaselineDeltaWorkspace } from "@/application/synthetic-delta-workspace";
import { seedEditingWorkspace } from "@/application/synthetic-editing-workspace";
import { seedJiraExportWorkspace } from "@/application/synthetic-jira-workspace";
import { ProjectService } from "@/application/project-service";
import { PlanningService } from "@/application/planning-service";
import { BaselineService } from "@/application/baseline-service";
import { scopeItems } from "@/db/schema";
import { and, eq } from "drizzle-orm";
import { seedSyntheticProject } from "@/application/synthetic-project";
import { createLargeSyntheticDataset } from "@/domain/fixtures/synthetic-project";
import { newUuidV7 } from "@/shared/uuid";

// Large synthetic API/browser fixture, unrelated to original-source validation.
export async function seedBrowserData(database: ScopeSigmaDatabase) {
  await seedLegacyBypassWorkspace(database);
  await seedExampleWorkspace(database);
  await seedCalculationReviewWorkspace(database);
  await seedBaselineDeltaWorkspace(database);
  await seedJiraExportWorkspace(database, "DEMO-JIRA");
  for (const code of ["DEMO-EDIT-ACTUAL", "DEMO-EDIT-DESKTOP", "DEMO-EDIT-LAPTOP", "DEMO-EDIT-CONFLICT", "DEMO-EDIT-ESTIMATE-CONFLICT", "DEMO-EDIT-GUIDE-DESKTOP", "DEMO-EDIT-GUIDE-LAPTOP", "DEMO-EDIT-A11Y"]) await seedEditingWorkspace(database, code);
  for (const code of ["DEMO-EDIT-DRAWER-DESKTOP", "DEMO-EDIT-DRAWER-LAPTOP", "DEMO-EDIT-DRAWER-CONCURRENT", "DEMO-EDIT-DRAWER-RETIRE", "DEMO-EDIT-MESSAGES", "DEMO-EDIT-GUARD"]) await seedEditingWorkspace(database, code);
  for (const width of ["DESKTOP", "LAPTOP"]) await seedEditingWorkspace(database, `DEMO-EDIT-JIRA-${width}`);
  // #1021: Weekly hours import (D-219 / ADR-116); its own project so the setting never affects the other Jira specs.
  await seedEditingWorkspace(database, "DEMO-EDIT-JIRA-WEEKLY");
  // #1042: close a week with the hours entered by hand (D-223); its own project, so no other weekly spec sees its snapshots.
  await seedEditingWorkspace(database, "DEMO-EDIT-HAND-WEEKLY");
  const service = new ProjectService(database);
  const actor = { ...(await service.ensureLocalUser({ externalKey: "synthetic-performance", name: "Performance fixture author" })), assurance: "LOCAL_UNVERIFIED" as const };
  // Dedicated read-only Plan fixture leaves existing scope/editing expectations intact.
  const plan = await service.createProject({ requestId: newUuidV7(), actor, code: "DEMO-PLAN", name: "Phase plan · synthetic example" });
  const planChange = await service.createChangeSet({ projectId: plan.projectId, requestId: newUuidV7(), actor, reasonCode: "OTHER",
    internalReason: "Synthetic recorded phase dates for Plan browser coverage", sourceType: "SYSTEM" });
  const planCommand = () => ({ projectId: plan.projectId, requestId: newUuidV7(), actor, changeSetId: planChange.entityId });
  const planning = new PlanningService(database);
  const parent = await planning.createPhase({ ...planCommand(), name: "Recorded delivery", phaseCode: "P1", parentPhaseId: null,
    sortOrder: 0, startDate: "2026-10-01", finishDate: "2026-11-13", workingDurationMinutes: "9600", calendarName: "Recorded synthetic calendar" });
  await planning.createPhase({ ...planCommand(), name: "Recorded implementation", phaseCode: "P1.1", parentPhaseId: parent.entityId,
    sortOrder: 0, startDate: "2026-10-05", finishDate: "2026-10-28", workingDurationMinutes: "4800", calendarName: null });
  await planning.createPhase({ ...planCommand(), name: "Awaiting finish", phaseCode: "P2", parentPhaseId: null,
    sortOrder: 1, startDate: "2026-11-02", finishDate: null, workingDurationMinutes: null, calendarName: null });
  await planning.createPhase({ ...planCommand(), name: "Dates not recorded", phaseCode: "P3", parentPhaseId: null,
    sortOrder: 2, startDate: null, finishDate: null, workingDurationMinutes: "0", calendarName: null });
  await seedProjectHistoryWorkspace(service, database);
  const project = await service.createProject({ requestId: newUuidV7(), actor, code: "PERF-3000", name: "3,000 work packages · synthetic performance fixture" });
  await seedSyntheticProject(database, { projectId: project.projectId, requestId: newUuidV7(), actor,
    dataset: createLargeSyntheticDataset(true) });
}

/** Dedicated read-only Project history fixture (#760): two people, two Change Sets, a baseline in between and a
 * later title revision, so the timeline, filters and "as of this change" identity are deterministic. */
async function seedProjectHistoryWorkspace(scopes: ProjectService, database: ScopeSigmaDatabase) {
  const person = async (key: string, name: string) => ({ ...(await scopes.ensureLocalUser({ externalKey: key, name })), assurance: "LOCAL_UNVERIFIED" as const });
  const ana = await person("synthetic-history-ana", "Ana History"), ben = await person("synthetic-history-ben", "Ben History");
  const { projectId } = await scopes.createProject({ requestId: newUuidV7(), actor: ana, code: "DEMO-HISTORY", name: "Project history · synthetic example" });
  const change = async (code: string, actor: typeof ana) => (await scopes.createChangeSet({ projectId, requestId: newUuidV7(), actor, code,
    reasonCode: "CLARIFIED_SCOPE", internalReason: `Synthetic ${code} for Project history browser coverage`, sourceType: "MANUAL" })).entityId;
  const command = (changeSetId: string, actor: typeof ana) => ({ projectId, requestId: newUuidV7(), actor, changeSetId });
  const first = await change("CS-A", ana);
  const root = await reviseSyntheticRoot(scopes, { ...command(first, ana), patch: { title: "Line 1" } });
  await new BaselineService(database).createBaseline({ projectId, actor: ana, name: "Offer", versionLabel: "v1" });
  const item = await scopes.createWorkPackage({ ...command(first, ana), parentScopeItemId: root.entityId, title: "Pump skid", sortOrder: 0 });
  const second = await change("CS-B", ben);
  await scopes.createTag({ ...command(second, ben), category: "FEATURE", name: "Hydraulics" });
  const [current] = await database.select({ id: scopeItems.currentRevisionId }).from(scopeItems)
    .where(and(eq(scopeItems.projectId, projectId), eq(scopeItems.id, item.entityId)));
  await scopes.reviseScopeItem({ ...command(second, ben), scopeItemId: item.entityId, baseRevisionId: current!.id, patch: { title: "Pump skid, revised" } });
}
