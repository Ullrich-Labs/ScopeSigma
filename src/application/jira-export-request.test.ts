import { describe, expect, it } from "vitest";
import { jiraExportRequest } from "./jira-export-service";

const ids = (count: number) => Array.from({ length: count }, (_, index) => `019ab3f0-1000-7a01-8000-${index.toString(16).padStart(12, "0")}`);

describe("Jira export request body (#744)", () => {
  it("accepts up to 1,000 ticked groups, beyond what a URL could carry", () => {
    expect(jiraExportRequest.parse({ groups: ids(1_000) }).groups).toHaveLength(1_000);
    expect(JSON.stringify({ groups: ids(500) }).length).toBeGreaterThan(16 * 1024);
  });

  it("refuses more than 1,000 groups, ids that are not UUIDs and unknown fields", () => {
    expect(jiraExportRequest.safeParse({ groups: ids(1_001) }).success).toBe(false);
    expect(jiraExportRequest.safeParse({ groups: ["not-a-uuid"] }).success).toBe(false);
    expect(jiraExportRequest.safeParse({ groups: [], write: true }).success).toBe(false);
  });

  it("accepts an epic key one character over the limit, so the domain can report it as malformed (#745 review)", () => {
    const [group] = ids(1);
    expect(jiraExportRequest.safeParse({ groups: [group], epicKeys: { [group!]: `A-${"1".repeat(99)}` } }).success).toBe(true);
    expect(jiraExportRequest.safeParse({ groups: [group], epicKeys: { [group!]: `A-${"1".repeat(100)}` } }).success).toBe(false);
  });
});

describe("Epic ticks in the request body (#1040)", () => {
  it("accepts up to 1,000 Epic groups and leaves them out when not sent, so the outermost exported groups are the epics", () => {
    expect(jiraExportRequest.parse({ groups: [], epics: ids(1_000) }).epics).toHaveLength(1_000);
    expect(jiraExportRequest.parse({ groups: [] }).epics).toBeUndefined();
    expect(jiraExportRequest.safeParse({ groups: [], epics: ids(1_001) }).success).toBe(false);
    expect(jiraExportRequest.safeParse({ groups: [], epics: ["not-a-uuid"] }).success).toBe(false);
  });
});
