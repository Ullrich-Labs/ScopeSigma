import { describe, expect, it } from "vitest";
import { buildMachineTimeline, type MachineTimelinePhase } from "./machine-timeline";
import { machineGroup, machineLabel } from "./machine-name";

let index = 0;
const phase = (name: string, startDate: string | null = null, finishDate: string | null = null, milestone?: string): MachineTimelinePhase =>
  ({ id: `p${index}`, name, startDate, finishDate, columnIndex: index++, endsWithMilestone: milestone !== undefined,
    resolvedMilestoneLabel: milestone ?? name });

describe("machineGroup", () => {
  it("splits a machine prefix from the phase label", () => {
    expect(machineGroup("M1 - Software")).toEqual({ machine: "M1", shortLabel: "Software" });
    expect(machineGroup("Line A – Design - Review")).toEqual({ machine: "Line A", shortLabel: "Design - Review" });
    expect(machineGroup("Software")).toEqual({ machine: null, shortLabel: "Software" });
    expect(machineGroup("Pre-study")).toEqual({ machine: null, shortLabel: "Pre-study" });
    expect(machineGroup("M1 - ")).toEqual({ machine: null, shortLabel: "M1 - " });
  });

  it("reads Mn as Machine n", () => {
    expect(machineLabel("M2")).toBe("Machine 2");
    expect(machineLabel("Line A")).toBe("Line A");
  });
});

describe("buildMachineTimeline", () => {
  it("groups phases into machine bands in first-phase order and spans the axis over every dated item", () => {
    const timeline = buildMachineTimeline([
      phase("M2 - Design", "2028-01-03", "2028-02-25"),
      phase("M1 - Design", "2028-01-10", "2028-03-31"),
      phase("M2 - Build", "2028-02-01", "2028-05-31"),
      phase("M1 - FAT", "2028-06-01", "2028-06-05"),
      phase("M1 - SAT1"),
      phase("Commissioning"),
      phase("M2 - Ship", "2028-07-03", "2028-07-03"),
    ]);
    expect(timeline.axis).toEqual({ start: "2028-01-03", finish: "2028-07-03" });
    expect(timeline.bands.map(band => [band.label, band.items.map(item => `${item.label}:${item.kind}`)])).toEqual([
      ["Machine 2", ["Design:bar", "Build:bar", "Ship:bar"]],
      ["Machine 1", ["Design:bar", "FAT:bar", "SAT1:undated"]],
      ["Other phases", ["Commissioning:undated"]],
    ]);
    expect(timeline.bands.flatMap(band => band.items).every(item => item.milestone === null)).toBe(true);
  });

  it("keeps a flagged phase's bar and assigns a milestone to its finish date", () => {
    const timeline = buildMachineTimeline([
      phase("M1 - Design", "2028-02-01", "2028-05-31", "Approved"),
      phase("M1 - Launch", null, "2028-06-30", "Live"),
      phase("M1 - Review", "2028-06-01", null, "Signed"),
    ]);
    expect(timeline.axis).toEqual({ start: "2028-02-01", finish: "2028-06-30" });
    expect(timeline.bands[0]?.items).toMatchObject([
      { kind: "bar", label: "Design", milestone: { label: "Approved", date: "2028-05-31" } },
      { kind: "undated", label: "Launch", milestone: { label: "Live", date: "2028-06-30" } },
      { kind: "undated", label: "Review", milestone: { label: "Signed", date: null } },
    ]);
  });

  it("keeps a project without machine prefixes in one band and lists invalid dates", () => {
    const timeline = buildMachineTimeline([
      phase("Design", "2026-01-05", "2026-01-16"),
      phase("Test"),
      phase("Rework", "2026-02-10", "2026-02-01"),
      phase("Release", "2026-02-14", "2026-02-14"),
    ]);
    expect(timeline.bands).toHaveLength(1);
    expect(timeline.bands[0]!.label).toBe("Phases");
    expect(timeline.bands[0]!.items.map(item => item.kind === "undated" ? item.reason : item.kind))
      .toEqual(["bar", "no dates", "invalid dates", "bar"]);
    expect(timeline.axis).toEqual({ start: "2026-01-05", finish: "2026-02-14" });
  });

  it("keeps milestones with reversed or invalid dates off the axis", () => {
    const timeline = buildMachineTimeline([
      phase("Design", "2026-01-05", "2026-01-16", "Design approved"),
      phase("Rework", "2028-01-05", "2027-01-16", "Approval"),
      phase("Installation", "2028-02-30", "2028-03-02", "Installed"),
    ]);
    expect(timeline.axis).toEqual({ start: "2026-01-05", finish: "2026-01-16" });
    expect(timeline.bands[0]?.items.slice(1)).toMatchObject([
      { kind: "undated", reason: "invalid dates", milestone: { label: "Approval", date: null } },
      { kind: "undated", reason: "invalid dates", milestone: { label: "Installed", date: null } },
    ]);
  });

  it("has no axis without dates", () => {
    expect(buildMachineTimeline([phase("M1 - Design"), phase("M1 - MRR")]).axis).toBeNull();
  });
});
