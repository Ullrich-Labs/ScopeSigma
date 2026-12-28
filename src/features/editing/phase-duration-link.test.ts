import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EditingSnapshot } from "@/contracts/editing";
import { useEditingSave } from "@/features/editing/api";
import { formatPhaseWorkingDays, phaseDemandBasisLabel } from "./phase-duration";
import {
  durationValidationError,
  endDateValidationError,
  initialDurationLink,
  onDurationEdited,
  onEndDateEdited,
  onStartDateEdited,
} from "./phase-duration-link";
import { PhaseEditor, PhaseList } from "./phase-editor";

vi.mock("@/features/editing/api", async importOriginal => ({
  ...await importOriginal<typeof import("@/features/editing/api")>(),
  useEditingSave: vi.fn(),
}));

function render(children: ReactNode) {
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, children));
}

function phaseSnapshot(): EditingSnapshot {
  return {
    project: { id: "project", code: "TEST", name: "Phase test", status: "ACTIVE", hidden: false, changeSequence: 1 },
    sequence: 1,
    items: [],
    phases: [
      {
        id: "p-dated", revisionId: "p-dated-r1", revisionNumber: 1, isCurrent: true,
        values: {
          parentPhaseId: null, phaseCode: "P1", name: "Implementation", sortOrder: 0,
          startDate: "2026-11-02", finishDate: "2026-12-02", workingDurationMinutes: "4800.000000",
          calendarName: null, notes: null, endsWithMilestone: false, milestoneLabel: null,
        },
      },
      {
        id: "p-single", revisionId: "p-single-r1", revisionNumber: 1, isCurrent: true,
        values: {
          parentPhaseId: null, phaseCode: "P2", name: "Kickoff", sortOrder: 1,
          startDate: "2026-11-02", finishDate: "2026-11-02", workingDurationMinutes: null,
          calendarName: null, notes: null, endsWithMilestone: false, milestoneLabel: null,
        },
      },
      {
        id: "p-undated", revisionId: "p-undated-r1", revisionNumber: 1, isCurrent: true,
        values: {
          parentPhaseId: null, phaseCode: null, name: "Handover", sortOrder: 2,
          startDate: "2026-12-03", finishDate: null, workingDurationMinutes: "2400.000000",
          calendarName: null, notes: null, endsWithMilestone: false, milestoneLabel: null,
        },
      },
    ],
    models: [], lookups: [], tags: [], dimensions: [], resourceTypes: [], departments: [], changeSets: [], reasonCodes: [], staffingSetting: { productiveHoursPerDay: "7.1", revisionId: null }, weeklyHoursSetting: { enabled: false, revisionId: null },
  };
}

beforeEach(() => {
  vi.mocked(useEditingSave).mockReturnValue({ busy: false, error: null, uncertain: false, submittedValues: undefined, reset: vi.fn(), save: vi.fn() });
});

describe("phase duration formatting and live date linking", () => {
  it("formats working days for plural, singular, weekend-only and missing dates", () => {
    expect(formatPhaseWorkingDays("2026-11-02", "2026-12-02")).toBe("23 working days");
    expect(formatPhaseWorkingDays("2026-11-02", "2026-11-02")).toBe("1 working day");
    expect(formatPhaseWorkingDays("2026-11-07", "2026-11-08")).toBe("0 working days");
    expect(formatPhaseWorkingDays("2026-11-02", null)).toBe("—");
    expect(formatPhaseWorkingDays(null, "2026-12-02")).toBe("—");
    expect(formatPhaseWorkingDays("2026-12-02", "2026-11-02")).toBe("—");
    expect(phaseDemandBasisLabel({ startDate: "2026-11-02", finishDate: "2026-11-13", workingDurationMinutes: "4800" })).toBe("10 working days × 7.1 h/day");
    expect(phaseDemandBasisLabel({ startDate: null, finishDate: null, workingDurationMinutes: "4800" })).toBe("80 h (legacy)");
    expect(phaseDemandBasisLabel({ startDate: null, finishDate: null, workingDurationMinutes: null })).toBe("Set phase dates");
  });

  it("updates end date when duration is edited and updates duration when end date is edited", () => {
    const opened = initialDurationLink("2026-11-02", "2026-11-13");
    expect(opened.durationText).toBe("10");

    const fromDuration = onDurationEdited(opened, "2026-11-02", "2026-11-13", "23");
    expect(fromDuration.finishDate).toBe("2026-12-02");
    expect(fromDuration.state.lastEdited).toBe("duration");

    const fromEndDate = onEndDateEdited(fromDuration.state, "2026-11-02", "2026-11-20");
    expect(fromEndDate.finishDate).toBe("2026-11-20");
    expect(fromEndDate.state.durationText).toBe("15");
    expect(fromEndDate.state.lastEdited).toBe("endDate");
    expect(fromEndDate.state.syncKey).toBeGreaterThan(fromDuration.state.syncKey);

    const cleared = onDurationEdited(fromEndDate.state, "2026-11-02", "2026-11-20", "");
    expect(cleared.finishDate).toBeNull();
    expect(cleared.state.durationText).toBe("");
  });

  it("keeps whichever of end date or phase duration was edited last when start date changes", () => {
    // Duration edited last: shifting start date shifts end date and preserves duration.
    const durationDriven = onDurationEdited(initialDurationLink(null, null), "2026-11-02", null, "10");
    expect(durationDriven.finishDate).toBe("2026-11-13");
    const shiftedStart = onStartDateEdited(durationDriven.state, durationDriven.finishDate, "2026-11-09");
    expect(shiftedStart.finishDate).toBe("2026-11-20");
    expect(shiftedStart.state.durationText).toBe("10");
    // Clearing Start date keeps End date intact rather than erasing it.
    const clearedStart = onStartDateEdited(shiftedStart.state, shiftedStart.finishDate, null);
    expect(clearedStart.startDate).toBeNull();
    expect(clearedStart.finishDate).toBe("2026-11-20");

    // End date edited last: shifting start date keeps end date and recalculates duration.
    const endDriven = onEndDateEdited(shiftedStart.state, "2026-11-09", "2026-11-20");
    const earlierStart = onStartDateEdited(endDriven.state, endDriven.finishDate, "2026-11-02");
    expect(earlierStart.finishDate).toBe("2026-11-20");
    expect(earlierStart.state.durationText).toBe("15");

    // Duration entered before start date computes end date as soon as start date is provided.
    const pending = onDurationEdited(initialDurationLink(null, null), null, null, "5");
    expect(pending.finishDate).toBeNull();
    expect(durationValidationError(pending.state.durationText, pending.state.lastEdited, null)).toContain("start date");
    const resolved = onStartDateEdited(pending.state, pending.finishDate, "2026-11-07"); // Saturday
    expect(resolved.finishDate).toBe("2026-11-13"); // Mon–Fri
    expect(durationValidationError(resolved.state.durationText, resolved.state.lastEdited, "2026-11-07")).toBeNull();
  });

  it("validates end-before-start, zero duration, missing start date and date overflow", () => {
    expect(endDateValidationError("2026-11-10", "2026-11-09")).toBe("End date cannot be before the start date.");
    expect(endDateValidationError("2026-11-10", "2026-11-10")).toBeNull();
    expect(durationValidationError("0", "endDate", "2026-11-07")).toBeNull();
    expect(durationValidationError("0", "duration", "2026-11-07")).toBe("Enter at least 1 working day.");
    expect(durationValidationError("10", "duration", null)).toBe("Set a start date first so the end date can be calculated.");
    expect(durationValidationError("5", "duration", "9999-12-30")).toContain("9999-12-31");
  });

  it("renders Phase duration in the phase list and editor without any Working duration field", () => {
    const snapshot = phaseSnapshot();
    const listMarkup = render(createElement(PhaseList, {
      snapshot, ready: true, onCreate: vi.fn(), onEdit: vi.fn(), onClose: vi.fn(),
    }));
    expect(listMarkup).toContain('<th scope="col">Phase duration</th>');
    expect(listMarkup).toContain("<td>23 working days</td>");
    expect(listMarkup).toContain("<td>1 working day</td>");
    expect(listMarkup).toContain("<td>—</td>");
    expect(listMarkup).not.toMatch(/Working duration/i);

    const editorMarkup = render(createElement(PhaseEditor, {
      snapshot, phase: snapshot.phases[0]!, changeSetId: "cs-1", onClose: vi.fn(), onSaved: vi.fn(),
    }));
    expect(editorMarkup).toContain('aria-label="Start date"');
    expect(editorMarkup).toContain('aria-label="End date"');
    expect(editorMarkup).toContain('aria-label="Phase duration (days)"');
    expect(editorMarkup).toContain('value="23"');
    expect(editorMarkup).not.toMatch(/Working duration/i);
  });
});
