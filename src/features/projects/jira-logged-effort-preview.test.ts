import { describe, expect, it } from "vitest";
import { analyzeJiraEffort, readJiraIssueFile } from "@/domain/jira-logged-effort/analyze";
import { formatJiraPreviewHours } from "./jira-logged-effort-dialog";

describe("Jira logged effort preview hours", () => {
  it.each([
    ["7.000000", "7"],
    ["7.500000", "7.5"],
    ["7.250001", "7.25"],
    ["7.255000", "7.26"],
    ["9.999999", "10"],
  ])("formats %s as %s", (hours, formatted) => {
    expect(formatJiraPreviewHours(hours)).toBe(formatted);
  });

  it.each([
    ["6.999999", "replace"],
    ["7.000000", "same"],
    ["7.000001", "lower"],
  ])("compares a file total of 7 with recorded hours of %s as %s", (recordedHours, change) => {
    const id = "019ab3f0-2000-7b02-8000-00000000d001";
    const csv = readJiraIssueFile(`Issue key,Time Spent,Labels
SYN-1,25200,wpid-${id}`);
    const { totals } = analyzeJiraEffort(csv, [{
      id, title: "Control logic", outlineCode: null, recordedHours, nodeType: "WORK_PACKAGE", lifecycleState: "ACTIVE",
    }]);
    expect(totals).toEqual([expect.objectContaining({ change, recordedHours, fileHours: "7.000000" })]);
    expect(formatJiraPreviewHours(recordedHours)).toBe("7");
  });
});
