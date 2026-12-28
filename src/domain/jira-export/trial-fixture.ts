import type { JiraExportInput, JiraExportScopeItem } from "./jira-export";

/** The owner-approved Rovo trial 3 (2026-11-28) as domain input; the expected package lives in fixtures/. */
const group = (id: string, parentId: string | null, sortOrder: number, title: string): JiraExportScopeItem =>
  ({ id, parentId, sortOrder, nodeType: "GROUP", title, description: null, discipline: null, tags: [], expectedEffortHours: null, allocations: [] });
const wp = (id: string, parentId: string, sortOrder: number, title: string, description: string, discipline: string, tags: string[],
  expected: string, allocations: Array<[string, string]>): JiraExportScopeItem =>
  ({ id, parentId, sortOrder, nodeType: "WORK_PACKAGE", title, description, discipline, tags, expectedEffortHours: expected,
    allocations: allocations.map(([phaseId, hours]) => ({ phaseId, hours, metric: "EXPECTED" as const })) });

export const TRIAL_IDS = {
  root: "019ab3f0-1000-7a01-8000-00000000a001",
  packaging: "019ab3f0-1000-7a01-8000-00000000a004",
  sealing: "019ab3f0-1000-7a01-8000-00000000a005",
  glueGroup: "019ab3f0-1000-7a01-8000-00000000a006",
  feeder: "019ab3f0-2000-7b02-8000-00000000d001",
  glue: "019ab3f0-2000-7b02-8000-00000000d002",
  printer: "019ab3f0-2000-7b02-8000-00000000d003",
  magazine: "019ab3f0-2000-7b02-8000-00000000d004",
  design: "019ab3f0-3000-7c03-8000-0000000000a1",
  build: "019ab3f0-3000-7c03-8000-0000000000b2",
} as const;

export function trialThreeInput(): JiraExportInput {
  const id = TRIAL_IDS;
  return {
    brand: "ScopeSigma",
    exportedAt: new Date("2026-11-28T12:11:00.000Z"),
    selectedGroupIds: [id.packaging],
    phases: [{ id: id.design, name: "Design" }, { id: id.build, name: "Build" }],
    items: [
      group(id.root, null, 0, "Line 4 retrofit"),
      group(id.packaging, id.root, 1, "Packaging"),
      wp(id.feeder, id.packaging, 1, "Carton feeder design", "Design the carton feeder and its guarding.", "Mechanical", ["Safety"], "12", [[id.design, "12.000000"]]),
      group(id.sealing, id.packaging, 2, "Sealing"),
      group(id.glueGroup, id.sealing, 1, "Glue unit"),
      wp(id.glue, id.glueGroup, 1, "Glue unit", "Select and integrate the hot-melt glue unit.", "Mechanical", ["Motion Control"], "24.000000", [[id.design, "6"], [id.build, "18"]]),
      wp(id.printer, id.packaging, 3, "Label printer integration", "Connect the label printer to the line controller.", "Software", ["Operator Interface"], "9.5", [[id.build, "9.500000"]]),
      wp(id.magazine, id.packaging, 4, "Carton magazine", "Build the carton magazine.", "Mechanical", [], "8", [[id.build, "8"]]),
    ],
  };
}
