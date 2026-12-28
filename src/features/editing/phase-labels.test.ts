import { describe, expect, it } from "vitest";
import type { EditingPhase } from "@/contracts/editing";
import { phaseOptionLabels } from "./phase-labels";

function phase(id: string, values: Partial<EditingPhase["values"]> = {}): EditingPhase {
  return { id, revisionId: `${id}-current`, revisionNumber: 7, isCurrent: true,
    values: { name: "Implementation", phaseCode: null, parentPhaseId: null, sortOrder: 0,
      startDate: null, finishDate: null, workingDurationMinutes: null, calendarName: null, notes: null, endsWithMilestone: false, milestoneLabel: null, ...values } };
}
const labels = (phases: EditingPhase[]) => [...phaseOptionLabels(phases).values()];

describe("phase option names", () => {
  it("shows unique names alone and keeps the pinned historical suffix", () => {
    const current = phase("a"), historical = { ...current, revisionId: "a-old", isCurrent: false };
    expect(labels([current, historical, phase("b", { name: "Handover" })])).toEqual([
      "Implementation", "Handover", "Implementation · pinned historical revision",
    ]);
  });
  it("disambiguates only duplicate names with their distinct codes", () => {
    expect(labels([phase("a", { phaseCode: "PLC" }), phase("b", { phaseCode: "SW" }), phase("c", { name: "Handover" })]))
      .toEqual(["Implementation · PLC", "Implementation · SW", "Handover"]);
  });
  it("uses dates when duplicate codes cannot distinguish names", () => {
    expect(labels([phase("a", { phaseCode: "SAME", startDate: "2026-01-01" }), phase("b", { phaseCode: "SAME", finishDate: "2026-02-01" })]))
      .toEqual(["Implementation · 2026-01-01 → Undated", "Implementation · Undated → 2026-02-01"]);
  });
  it("falls back to stable ordinals when names, codes and dates repeat or are absent", () => {
    const a = phase("a"), b = phase("b");
    expect(labels([b, a])).toEqual(["Implementation · phase 2", "Implementation · phase 1"]);
    expect(labels([a, b])).toEqual(["Implementation · phase 1", "Implementation · phase 2"]);
  });
  it("keeps literal singleton names even when they match generated duplicate labels", () => {
    expect(labels([phase("a", { phaseCode: "PLC" }), phase("b", { phaseCode: "SW" }), phase("c", { name: "Implementation · PLC" })]))
      .toEqual(["Implementation · PLC · phase 1", "Implementation · SW", "Implementation · PLC"]);
  });
  it("keeps a historical option distinct from a current phase named like it", () => {
    const current = phase("a"), historical = { ...current, revisionId: "a-old", isCurrent: false };
    expect(labels([current, historical, phase("b", { name: "Implementation · pinned historical revision" })])).toEqual([
      "Implementation", "Implementation · pinned historical revision", "Implementation · pinned historical revision · 1",
    ]);
  });
});
