import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { analyzeJiraEffort, readJiraIssueFile, type JiraEffortScopeItem } from "./analyze";

const fixture = readFileSync(new URL("./fixtures/jira-issue-export.csv", import.meta.url), "utf8");
const id1 = "019ab3f0-2000-7b02-8000-00000000d001";
const id2 = "019ab3f0-2000-7b02-8000-00000000d002";

const item = (id: string, fields: Partial<JiraEffortScopeItem> = {}): JiraEffortScopeItem => ({
  id, title: id, outlineCode: null, recordedHours: "17.000000", nodeType: "WORK_PACKAGE", lifecycleState: "ACTIVE", ...fields,
});
const scope = [item(id1), item(id2), item("missing"), item("group", { nodeType: "GROUP" }), item("retired", { lifecycleState: "RETIRED" })];
const analyze = (content: string) => analyzeJiraEffort(readJiraIssueFile(content), scope);
const header = "Issue key,Time Spent,Labels,Labels\n";

describe("Jira issue CSV", () => {
  it("handles Jira headings, repeated labels, escaped and multiline fields, and rounds after summing own time", () => {
    expect(readJiraIssueFile(fixture)[0]!.summary).toBe('Motion, part "A"');
    const result = analyze("\uFEFF" + fixture.replaceAll("\n", "\r\n"));
    expect(result.totals).toEqual([expect.objectContaining({ id: id1, fileHours: "1.250278", issueCount: 2, change: "lower" })]);
    expect(result.unchanged).toEqual([expect.objectContaining({ id: id2, recordedHours: "17.000000", reason: "No time logged in the file" })]);
    expect(readJiraIssueFile(fixture)[3]!.summary).toBe("Epics\nalso have descriptions");
    expect(result.problems).toEqual([]);
  });

  it("reports an epic without an exported group label", () => {
    const result = analyze("Issue key,Issue Type,Time Spent,Labels\nS-1,Epic,120,Roadmap");
    expect(result.problems).toEqual([expect.objectContaining({ row: 2, issueKey: "S-1", reason: "No work-package label." })]);
    expect(result.totals).toEqual([]);
  });

  it("skips exported epics while keeping mixed-file problems and valid totals", () => {
    const result = analyze(header + [
      "S-1,120,grpid-group,phase-Design",
      "S-2,3600,,",
      "S-3,3600,wpid-group,",
      `S-4,3600,wpid-${id1},wpid-${id1}`,
      `S-5,3600,wpid-${id2},`,
      "S-6,120,grpid-group,grpid-other",
      "S-7,120,grpid-,",
      "S-8,,grpid-group,",
      "S-9,000,grpid-group,",
    ].join("\n"));
    expect(result.problems.map(({ row, reason }) => [row, reason])).toEqual([
      [3, "No work-package label."],
      [4, "The label names a group."],
      [5, "More than one work-package label."],
      [7, "No work-package label."],
      [8, "No work-package label."],
    ]);
    expect(result.epicRowsWithLoggedTime).toBe(1);
    expect(result.unchanged.map(item => item.id)).toEqual([id1]);
    expect(result.totals).toEqual([expect.objectContaining({ id: id2, fileHours: "1.000000", issueCount: 1 })]);
  });

  it("keeps issue key checks for rows with an exported group label", () => {
    const result = analyze(header + [
      ",120,grpid-group,",
      "S-1,120,grpid-group,",
      `S-1,3600,wpid-${id1},`,
    ].join("\n"));
    expect(result.problems.map(({ reason }) => reason)).toEqual([
      "Issue key is empty.", "Issue key is repeated in this file.", "Issue key is repeated in this file.",
    ]);
    expect(result.totals).toEqual([]);
  });

  it("accepts semicolon, optional Summary, a final empty cell, and records explicit zero", () => {
    const result = analyze(`"Issue key";"Time Spent";"Labels";"Labels"\rS-1;0;wpid-${id1};`);
    expect(result.totals).toEqual([expect.objectContaining({ id: id1, fileHours: "0.000000", issueCount: 1, change: "lower" })]);
  });

  it.each(["Issue key", "Time Spent", "Labels"])("refuses a missing %s heading", column => {
    expect(() => analyze(["Issue key", "Time Spent", "Labels"].filter(name => column !== name).join(",")))
      .toThrow(`Missing required CSV columns: ${column}.`);
  });

  it.each(['S-1,"100,wpid-thing,', 'S-1,100,wpid-thing,"bad"x', "S-1,100", "S-1,100,a,b,c"])("rejects malformed CSV %s", row => {
    expect(() => analyze(header + row)).toThrow(/CSV/);
  });

  it.each([
    ["S-1,120,,", "No work-package label."],
    [`S-1,120,wpid-${id1},wpid-${id2}`, "More than one work-package label."],
    [`S-1,120,wpid-${id1},wpid-${id1}`, "More than one work-package label."],
    ["S-1,120,wpid-unknown,", "The label names no work package in this project."],
    ["S-1,120,wpid-group,", "The label names a group."],
    ["S-1,120,wpid-retired,", "The work package is retired."],
    [`S-1,-1,wpid-${id1},`, "Time Spent must be a whole number of seconds, zero or above."],
    [`S-1,0.5,wpid-${id1},`, "Time Spent must be a whole number of seconds, zero or above."],
    [`S-1, 1,wpid-${id1},`, "Time Spent must be a whole number of seconds, zero or above."],
    [`,120,wpid-${id1},`, "Issue key is empty."],
    [`S-1,10000000000000000,wpid-${id1},`, "Time Spent is too large to record."],
  ])("classifies %s with one reason", (row, reason) => {
    expect(analyze(header + row).problems).toEqual([expect.objectContaining({ row: 2, reason })]);
  });

  it("blocks subtotals for every active work package named by a bad or repeated row, including the earlier duplicate", () => {
    const result = analyze(header + [
      `S-1,3600,wpid-${id1},`, `S-2,bad,wpid-${id1},`, `S-3,3600,wpid-${id2},`,
      `S-3,3600,wpid-${id2},`, `S-4,61200,wpid-missing,`,
    ].join("\n"));
    expect(result.totals).toEqual([expect.objectContaining({ id: "missing", fileHours: "17.000000", change: "same" })]);
    expect(result.unchanged.map(item => item.id)).toEqual([id1, id2]);
    expect(result.problems.map(row => [row.row, row.reason])).toEqual([
      [3, "Time Spent must be a whole number of seconds, zero or above."],
      [4, "Issue key is repeated in this file."], [5, "Issue key is repeated in this file."],
    ]);
  });

  it("keeps a work package unchanged if its valid seconds add up beyond the stored range", () => {
    const result = analyze(header + `S-1,2000000000000000,wpid-${id1},\nS-2,2000000000000000,wpid-${id1},`);
    expect(result.totals).toEqual([]);
    expect(result.unchanged[0]?.reason).toBe("The file total is too large to record.");
  });
});
