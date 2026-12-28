import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ProjectHistoryEvent } from "@/contracts/project-history";
import { HistoryEventRow } from "./project-history-screen";

const base: ProjectHistoryEvent = {
  id: "event", sequence: 7, at: "2026-11-28T10:00:00.000Z", type: "CHANGE_SET_CREATED", actor: { id: "ana", name: "Ana" },
  subjectType: "PROJECT", itemId: null, code: null, title: null, identity: "NONE", changedFields: [], detail: null,
};

/** The text of each cell in one rendered row: change, subject, details, time, actions. */
function cells(event: ProjectHistoryEvent): string[] {
  const markup = renderToStaticMarkup(createElement("table", null, createElement("tbody", null,
    createElement(HistoryEventRow, { event, showPerson: false, onOpenItem() {} }))));
  return [...markup.matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>/g)].map(match => match[1]!.replace(/<[^>]+>/g, ""));
}

describe("Project history event rows (#786)", () => {
  it("shows a project-level change as Project with its description under Details", () => {
    const [change, subject, details] = cells({ ...base, type: "PROJECT_VISIBILITY_CHANGED", detail: "Hidden from the project list" });
    expect(change).toBe("Project hidden or shown");
    expect(subject).toBe("Project");
    expect(details).toBe("Hidden from the project list");
  });

  it("shows a new phase's code and name once", () => {
    const row = cells({ ...base, type: "PHASE_CREATED", subjectType: "PHASE", code: "P1", title: "Design", identity: "AS_OF_EVENT", detail: "P1 · Design" });
    expect(row[1]).toBe("P1 · Designas of this change");
    expect(row[2]).toBe("—");
    expect(row.join("|").match(/P1 · Design/g)).toHaveLength(1);
  });

  it("shows old and new phase values with editor labels and matching units", () => {
    const row = cells({ ...base, type: "PHASE_REVISED", subjectType: "PHASE", changedFields: ["finishDate", "endsWithMilestone", "milestoneLabel"], phaseChanges: [
      { field: "finishDate", before: "2027-03-03", after: "2027-03-10" },
      { field: "durationDays", before: 1, after: 6 },
      { field: "endsWithMilestone", before: false, after: true },
      { field: "milestoneLabel", before: null, after: "Design ready" },
    ] });
    expect(row[2]).toBe("End date: 3 Mar 2027 → 10 Mar 2027 · Phase duration (days): 1 working day → 6 working days · Ends with milestone: No → Yes · Milestone label: — → Design ready");
  });

  it("uses phase editor labels when an older event has only changed fields", () => {
    const row = cells({ ...base, type: "PHASE_REVISED", subjectType: "PHASE", changedFields: ["startDate", "finishDate"] });
    expect(row[2]).toBe("Changed: Start date, End date");
  });

  it("keeps a recorded vocabulary name in the subject column only", () => {
    const row = cells({ ...base, type: "TAG_CREATED", subjectType: "TAG", identity: "RECORDED", detail: "Hydraulics" });
    expect(row[1]).toBe("Hydraulicsas recorded");
    expect(row[2]).toBe("—");
  });
});
