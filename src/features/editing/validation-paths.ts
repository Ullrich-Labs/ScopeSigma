import type { EditingError } from "@/contracts/editing";

export type ValidationPath = Array<string | number>;
export type ValidationIssue = NonNullable<NonNullable<EditingError["details"]>["issues"]>[number];

/** Match in the editor without rewriting the server's original issue path. */
export function editorIssuePath(issue: ValidationIssue, failure: EditingError): ValidationPath {
  const path = [...issue.path];
  if (path[0] === "values" || path[0] === "patch") path.shift();
  if (failure.details?.calculationCode && path[0] !== "inputsJson") path.unshift("inputsJson");
  return path;
}

function valueAt(value: object, path: ValidationPath): unknown {
  let current: unknown = value;
  for (const part of path) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string | number, unknown>)[part];
  }
  return current;
}

export function currentValidationIssues(failure: EditingError, submitted: object | undefined, draft: object): ValidationIssue[] {
  if (!submitted) return [];
  return (failure.details?.issues ?? []).filter(issue => {
    const path = editorIssuePath(issue, failure);
    if (!path.length) return false;
    // Rows have no stable client identity. Invalidate list associations on any
    // list edit, including add/remove, rather than attaching an old index to a
    // different row. The next explicit preview/save validates the new list.
    const comparedPath = path[0] === "inputsJson" && path[1] === "lines" ? path.slice(0, 2) : ["allocations", "resourceAssignments", "tagIds", "dimensionValueIds", "tags", "dimensions", "dimensionValues", "resourceTypes"].includes(String(path[0])) ? [path[0]!] : path;
    return JSON.stringify(valueAt(submitted, comparedPath)) === JSON.stringify(valueAt(draft, comparedPath));
  });
}

export function issuesForPaths(issues: ValidationIssue[], failure: EditingError, paths: ValidationPath[]): ValidationIssue[] {
  return issues.filter(issue => paths.some(path => JSON.stringify(path) === JSON.stringify(editorIssuePath(issue, failure))));
}
