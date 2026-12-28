import { describe, expect, it } from "vitest";
import type { EditingError } from "@/contracts/editing";
import { currentValidationIssues, editorIssuePath, issuesForPaths } from "@/features/editing/validation-paths";

const failure = (paths: Array<Array<string | number>>, calculation = false): EditingError => ({
  code: "VALIDATION_FAILED", message: "Check proposal", retryable: false,
  details: { ...(calculation ? { calculationCode: "INVALID_INPUT" } : {}), issues: paths.map(path => ({ path, message: `Invalid ${path.join(".")}` })) },
});

describe("editor validation paths", () => {
  it("matches create, revise and calculator input paths without changing the original", () => {
    for (const prefix of ["values", "patch"]) {
      const error = failure([[prefix, "allocations", 1, "hours"]]);
      const issue = error.details!.issues![0]!;
      expect(editorIssuePath(issue, error)).toEqual(["allocations", 1, "hours"]);
      expect(issue.path).toEqual([prefix, "allocations", 1, "hours"]);
      expect(issuesForPaths([issue], error, [["allocations", 0, "hours"]])).toEqual([]);
      expect(issuesForPaths([issue], error, [["allocations", 1, "hours"]])).toEqual([issue]);
      expect(issuesForPaths([issue], error, [["allocations", "1", "hours"]])).toEqual([]);
    }
    const error = failure([["selectedEffortOverride", "reason"]], true);
    expect(editorIssuePath(error.details!.issues![0]!, error)).toEqual(["inputsJson", "selectedEffortOverride", "reason"]);
    const wrapped = failure([["values", "inputsJson", "directEffortHours"]], true);
    expect(editorIssuePath(wrapped.details!.issues![0]!, wrapped)).toEqual(["inputsJson", "directEffortHours"]);
  });

  it("clears corrected fields while retaining untouched issues and request-level summaries", () => {
    const error = failure([["patch", "title"], ["patch", "description"], []]);
    const submitted = { title: " ", description: "bad" };
    expect(currentValidationIssues(error, submitted, { title: "Corrected", description: "bad" })).toEqual([error.details!.issues![1]]);
    expect(error.details!.issues).toHaveLength(3);
    expect(currentValidationIssues(error, undefined, submitted)).toEqual([]);
  });

  it("invalidates old repeated-row associations after edits, addition, removal or reorder", () => {
    for (const key of ["allocations", "resourceAssignments", "tags", "dimensions", "dimensionValues", "resourceTypes"]) {
      const error = failure([["values", key, 1, "hours"], ["values", key, 1], ["values", key]]);
      const rows = [{ hours: "1" }, { hours: "bad" }];
      expect(currentValidationIssues(error, { [key]: rows }, { [key]: structuredClone(rows) })).toHaveLength(3);
      for (const changed of [[rows[1]], [rows[1], rows[0]], [...rows, { hours: "0" }], [rows[0], { hours: "2" }]]) {
        expect(currentValidationIssues(error, { [key]: rows }, { [key]: changed })).toEqual([]);
      }
    }
  });

  it("keeps phase identity aliases exact and does not spread a row issue to every field", () => {
    const error = failure([["patch", "allocations", 1, "phaseId"], ["patch", "allocations", 1]]);
    const issues = error.details!.issues!;
    expect(issuesForPaths(issues, error, [["allocations", 1, "phaseRevisionId"], ["allocations", 1, "phaseId"]])).toEqual([issues[0]]);
    expect(issuesForPaths(issues, error, [["allocations", 1]])).toEqual([issues[1]]);
    expect(issuesForPaths(issues, error, [["allocations", 1, "hours"]])).toEqual([]);
  });
});
