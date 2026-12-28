import { allocationsWithMetric, phasesInDisplayOrder } from "@/application/current-allocations";
import { readProjectExportSnapshot } from "@/application/project-export-service";
import type { StaffingResponse } from "@/contracts/staffing";
import { readProductiveHoursSetting } from "@/application/staffing-setting-service";
import type { ScopeSigmaDatabase } from "@/db/client";
import { buildStaffingMatrix, type StaffingMatrixInput } from "@/domain/staffing/staffing-matrix";

type Snapshot = Awaited<ReturnType<typeof readProjectExportSnapshot>>;

/** The project's central Department/Expertise list in list order; work packages refer to it by stable ID (D-207 / ADR-109). */
function departmentsOf(snapshot: Snapshot): StaffingMatrixInput["departments"] {
  return (snapshot.departments ?? []).map(department => ({ id: department.id, name: department.name, retired: department.lifecycleState === "RETIRED" }));
}

export interface StaffingExportData extends StaffingResponse {
  project: { code: string; name: string };
}

/** Read-only: one repeatable-read snapshot, no writes (ADR-110 decision 1). */
export async function readStaffingExport(database: ScopeSigmaDatabase, projectId: string): Promise<StaffingExportData> {
  return database.transaction(async tx => {
    const snapshot = await readProjectExportSnapshot(tx, projectId);
    const setting = await readProductiveHoursSetting(tx, projectId, snapshot.project.changeSequence);
    const allocations = await allocationsWithMetric(tx, projectId, snapshot.estimates.map(estimate => estimate.id));
    const estimateByItem = new Map(snapshot.estimates.map(estimate => [estimate.scopeItemId, estimate]));
    const matrix = buildStaffingMatrix({
      productiveHoursPerDay: setting.value,
      departments: departmentsOf(snapshot),
      phases: phasesInDisplayOrder(snapshot.phases).map(phase => ({ id: phase.phaseId, name: phase.name, code: phase.phaseCode,
        startDate: phase.startDate, finishDate: phase.finishDate,
        endsWithMilestone: phase.endsWithMilestone, milestoneLabel: phase.milestoneLabel })),
      workPackages: snapshot.scope.filter(item => item.nodeType === "WORK_PACKAGE").map(item => {
        const estimate = estimateByItem.get(item.scopeItemId);
        return { id: item.scopeItemId, code: item.outlineCode, title: item.title, departmentId: item.departmentId, contractType: item.contractType,
          retired: item.lifecycleState !== "ACTIVE", expectedEffortHours: estimate?.expectedEffortHours ?? null,
          allocations: estimate ? (allocations.get(estimate.id) ?? []).map(({ phaseId, hours, metric }) => ({ phaseId, hours, metric })) : [] };
      }),
    });
    return { project: { code: snapshot.project.code, name: snapshot.project.name }, sequence: snapshot.project.changeSequence, matrix, settingRevisionId: setting.revisionId };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

/** Read-only: one repeatable-read snapshot, no writes (ADR-110 decision 1). */
export async function readStaffing(database: ScopeSigmaDatabase, projectId: string): Promise<StaffingResponse> {
  const { sequence, matrix, settingRevisionId } = await readStaffingExport(database, projectId);
  return { sequence, matrix, settingRevisionId };
}
