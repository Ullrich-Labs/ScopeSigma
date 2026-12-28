import { PROJECT_TRANSFER_FORMAT, PROJECT_TRANSFER_VERSION, type ProjectTransferDocument, type TransferWorkPackage } from "@/contracts/project-transfer";

export function copyFixture(code: string, leafCount = 1): ProjectTransferDocument {
  const tag = { category: "Feature", name: "Safety" };
  return {
    format: PROJECT_TRANSFER_FORMAT, formatVersion: PROJECT_TRANSFER_VERSION,
    project: { code, name: "Synthetic copy source" },
    phases: [{ ref: "engineering", name: "Engineering" }, { ref: "fabrication", name: "Fabrication" }],
    tags: [tag],
    dimensions: [{ key: "machine", name: "Machine", isMultiValue: false, values: [{ key: "cell", label: "Cell" }] }],
    resourceTypes: [{ key: "SW", name: "Software" }, { key: "FIELD", name: "Field technicians" }],
    scope: { type: "GROUP", ref: "scope", title: "Source scope", children: Array.from({ length: leafCount }, (_, index): TransferWorkPackage => ({
      type: "WORK_PACKAGE", ref: `work-${index}`, title: `Work package ${index + 1}`,
      outlineCode: `OLD-${index + 1}`, actualEffortHours: "2.125", statusCode: "STARTED",
      description: "Synthetic copy description", discipline: "Engineering", tags: [tag],
      dimensionValues: [{ dimension: "machine", value: "cell" }],
      resources: [
        { resourceType: "SW", phase: "engineering", percent: "22.25" },
        { resourceType: "FIELD", phase: "fabrication", percent: "130" },
      ],
      estimate: {
        model: "direct_hours", inputs: { directEffortHours: "10", commercialMode: "FIXED", commercialBufferRate: "0" },
        phaseAllocation: { mode: "HOURS", rows: [{ phase: "engineering", value: "7" }, { phase: "fabrication", value: "3" }] },
      },
    })) },
  };
}

export function copyTargetFixture(code: string): ProjectTransferDocument {
  return {
    format: PROJECT_TRANSFER_FORMAT, formatVersion: PROJECT_TRANSFER_VERSION,
    project: { code, name: "Synthetic copy target" },
    phases: [{ ref: "engineering", name: "ENGINEERING" }, { ref: "construction", name: "Construction" }],
    resourceTypes: [{ key: "TARGET_SW", name: "Software" }],
    scope: { type: "GROUP", ref: "parent", title: "Target root", children: [{ type: "GROUP", ref: "existing", title: "Existing child" }] },
  };
}
