import type { ProjectTransferDocument, TransferWorkPackage, TransferGroup, TransferPhase } from "@/contracts/project-transfer";
export function transferFixture(): ProjectTransferDocument {
  return { format: "scopesigma.project-transfer", formatVersion: "1.8", project: { code: "IMPORT-TEST", name: "Import test" },
    changeSet: { reasonCode: "OTHER", internalReason: "Import test" },
    resourceTypes: [{ key: "PLC", name: "Programmer" }], tags: [{ category: "FEATURE", name: "Safety" }],
    dimensions: [{ key: "machine", name: "Machine", isMultiValue: false, values: [{ key: "a", label: "A" }, { key: "b", label: "B" }] }],
    phases: [{ ref: "design", name: "Design" }, { ref: "test", name: "Testing" }],
    scope: { ref: "root", type: "GROUP", title: "Project", children: [transferWorkPackage()] } };
}
export function transferWorkPackage(ref = "work"): TransferWorkPackage {
  return { ref, type: "WORK_PACKAGE", title: "Work", estimate: { model: "direct_hours", inputs: { directEffortHours: "10", commercialMode: "EFFORT_DRIVEN" }, phaseAllocation: { mode: "HOURS", rows: [{ phase: "design", value: "10" }] } } };
}

/** F-19's 10 tags per item, expanded to both hierarchy/count maxima and denser rows. */
export function maximumTransferDocument() {
  const d = transferFixture();
  d.tags = Array.from({ length: 10 }, (_, i) => ({ category: "FEATURE", name: `Tag ${i}` }));
  d.phases = [{ ref: "p-0", name: "Phase" }];
  let phase = d.phases[0]!;
  for (let i = 1; i < 64; i++) { const child: TransferPhase = { ref: `p-${i}`, name: "Phase", children: [] }; phase.children = [child]; phase = child; }
  d.phases.push(...Array.from({ length: 936 }, (_, i) => ({ ref: `p-${i + 64}`, name: "Phase", workingDurationMinutes: "9600" })));
  let group = d.scope!;
  for (let i = 1; i < 63; i++) { const child: TransferGroup = { ref: `g-${i}`, title: "Group", type: "GROUP", children: [] }; group.children = [child]; group = child; }
  group.children = Array.from({ length: 4937 }, (_, i) => {
    const w = transferWorkPackage(`w-${i}`);
    w.tags = d.tags;
    w.dimensionValues = [{ dimension: "machine", value: "a" }];
    w.resources = [{ resourceType: "PLC", phase: "p-64", percent: "20" }];
    w.estimate!.phaseAllocation.rows = Array.from({ length: 10 }, (_, i) => ({ phase: `p-${i + 64}`, value: "1" }));
    return w;
  });
  return d;
}
export function measureTransferDocument(input: unknown) {
  let nodes = 0, depth = 0, arrayLength = 0;
  const walk = (value: unknown, level: number) => {
    nodes++; depth = Math.max(depth, level);
    if (Array.isArray(value)) { arrayLength = Math.max(arrayLength, value.length); for (const child of value) walk(child, level + 1); }
    else if (value && typeof value === "object") for (const child of Object.values(value)) walk(child, level + 1);
  };
  walk(input, 1); return { nodes, depth, arrayLength, bytes: Buffer.byteLength(JSON.stringify(input)) };
}
