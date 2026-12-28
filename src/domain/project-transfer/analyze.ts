import { transferDepartmentName } from "./departments";
import { legacyInputGuard } from "@/domain/calculators/legacy-input-guard";
import { parseProjectTransferDocument, PROJECT_TRANSFER_LIMITS, type ProjectTransferDocument, type ProjectTransferSourceVersion, type TransferPhase, type TransferScopeItem, type TransferEstimate } from "@/contracts/project-transfer";
import { calculateVersionedModel, managedModels } from "@/domain/calculators/registry";
import { CalculatorInputError, type CalculatorResult } from "@/domain/calculators/types";
import { decimal, ExactDecimal, fixedDecimal } from "@/domain/decimal";
import { validateEstimateValues, type EstimateTotals } from "@/domain/estimation/validate-estimate";
import { validateHierarchy } from "@/domain/hierarchy/validate-hierarchy";
import { validatePhaseHierarchy } from "@/domain/phases/validate-phase-hierarchy";
import { normalizeControlledName, storedTagName } from "@/domain/project-vocabulary";

import { projectIdentitySchema } from "@/domain/project-creation-schema";
import { transferJsonBudgetExceeded } from "./json-budget";
import { MAX_TRANSFER_ISSUES, markTransferIssuesTruncated, transferIssueCollector, type TransferIssue } from "./issues";
export type { TransferIssue } from "./issues";
export interface Placed<T> { data: T; parent: number | null; sortOrder: number; path: string }
export interface ResolvedEstimate { calculator: CalculatorResult; totals: EstimateTotals; target: string; allocations: { phase: number; hours: string }[] }
export interface ResolvedItem extends Placed<TransferScopeItem> {
  tags: number[]; values: { dimension: number; value: number }[];
  resources: { resourceType: number; phase: number | null; assignmentUnits: string | null; sortOrder: number }[];
  estimate: ResolvedEstimate | null;
}
export interface TransferPlan { document: ProjectTransferDocument; phases: Placed<TransferPhase>[]; items: ResolvedItem[] }
export interface TransferAnalysis {
  sha256: string; project: { code: string; name: string } | null;
  sourceFormatVersion: ProjectTransferSourceVersion | null;
  counts: { scopeItems: number; groups: number; workPackages: number; estimates: number; phases: number; resourceTypes: number; tags: number; dimensions: number; dimensionValues: number; resourceAssignments: number };
  hoursPerPhase: { ref: string; name: string; beforeHours: string; afterHours: string }[];
  calculationDifferences: { ref: string; oldVersion: string | null; newVersion: string; before: EstimateTotals | null; after: EstimateTotals; allocations: { phase: string; beforeHours: string; afterHours: string }[] }[];
  errors: TransferIssue[]; warnings: TransferIssue[]; truncatedIssueCount: number; omittedIssueCountUnknown?: boolean;
  reviewNotes: ProjectTransferDocument["reviewNotes"];
  rationales: { ref: string; rationale: string }[];
  changeSet: ProjectTransferDocument["changeSet"];
  plan: TransferPlan | null;
}
export type TransferPreview = Omit<TransferAnalysis, "plan"> & { fingerprint: string };
const pointer = (parts: PropertyKey[]) => "/" + parts.map(part => String(part).replaceAll("~", "~0").replaceAll("/", "~1")).join("/");
const pair = (a: string, b: string) => JSON.stringify([a, b]);
const totalKeys = ["expectedEffortHours", "contingencyHours", "commercialBufferHours", "quotedEffortHours"] as const;

/** Quantise the target once, floor every share, then award residual microhours in file order on ties. */
export function largestRemainderHours(total: string, weights: readonly string[]): string[] {
  const units = decimal(total).times("1000000").toDecimalPlaces(0);
  const sum = weights.reduce((n, w) => n.plus(w), decimal("0"));
  if (units.isNegative() || weights.some(w => decimal(w).isNegative()) || (sum.isZero() && !units.isZero())) throw new Error("A positive effort needs non-negative, nonzero allocation weights.");
  if (sum.isZero()) return weights.map(() => "0.000000");
  const shares = weights.map((w, index) => {
    const exact = units.times(w).div(sum);
    const floor = exact.toDecimalPlaces(0, ExactDecimal.ROUND_FLOOR);
    return { index, floor, remainder: exact.minus(floor) };
  });
  const remaining = units.minus(shares.reduce((n, s) => n.plus(s.floor), decimal("0"))).toNumber();
  const ranked = [...shares].sort((a, b) => b.remainder.comparedTo(a.remainder) || a.index - b.index);
  for (let i = 0; i < remaining; i++) ranked[i]!.floor = ranked[i]!.floor.plus(1);
  return shares.map(s => fixedDecimal(s.floor.div("1000000"), 6));
}

function flatten<T extends { children?: T[] }>(roots: T[], rootPath: string, single = false): Placed<T>[] {
  const result: Placed<T>[] = [];
  const stack = roots.map((data, sortOrder) => ({ data, parent: null as number | null, sortOrder, path: single ? rootPath : `${rootPath}/${sortOrder}` })).reverse();
  while (stack.length) {
    const node = stack.pop()!;
    const index = result.length;
    result.push(node);
    for (let i = (node.data.children?.length ?? 0) - 1; i >= 0; i--) stack.push({ data: node.data.children![i]!, parent: index, sortOrder: i, path: `${node.path}/children/${i}` });
  }
  return result;
}

export interface TransferEstimateContext {
  ref: string; path: string; phaseIndex: ReadonlyMap<string, number>; parentPhases: ReadonlySet<number>;
  issue: ReturnType<typeof transferIssueCollector>; warnParent?: boolean;
}
/** Structural allocation checks run even when a refresh preserves an old calculator. */
export function checkTransferAllocation(e: TransferEstimate, context: TransferEstimateContext & { expectedEffort?: string; checkRows?: boolean }): number[] {
  const { path, ref, issue } = context, subject = `scope:${ref}`;
  const seen = new Set<string>();
  const phases = e.phaseAllocation.rows.map((row, i) => {
    const phase = context.phaseIndex.get(row.phase), rowPath = `${path}/phaseAllocation/rows/${i}`;
    if (context.checkRows !== false) {
      if (seen.has(row.phase)) issue("E8", rowPath, "Phase allocation repeats.", subject);
      if (phase === undefined) issue("E4", rowPath, `Unknown phase ref ${row.phase}.`, subject);
      else if (context.warnParent !== false && context.parentPhases.has(phase)) issue("W2", rowPath, `Uses parent phase ${row.phase}.`, subject);
    }
    seen.add(row.phase); return phase ?? -1;
  });
  const effort = context.expectedEffort;
  if (e.phaseAllocation.rows.length === 0) {
    if (effort !== undefined && !decimal(effort).isZero()) issue("E8", `${path}/phaseAllocation`, "A positive effort requires allocation rows.", subject);
  } else if (e.phaseAllocation.mode === "PERCENT" && !e.phaseAllocation.rows.reduce((n, row) => n.plus(row.value), decimal("0")).equals(100)) {
    issue("E8", `${path}/phaseAllocation`, "PERCENT rows must total exactly 100.", subject);
  }
  return phases;
}
/** Import resolution, shared verbatim with written refresh estimates. */
export function resolveTransferEstimate(e: TransferEstimate, context: TransferEstimateContext) {
  const { path, ref, issue } = context, subject = `scope:${ref}`;
  const allocationPhases = e.phaseAllocation.rows.map(row => context.phaseIndex.get(row.phase) ?? -1);
  let estimate: ResolvedEstimate | null = null;
  let difference: TransferAnalysis["calculationDifferences"][number] | null = null;

  try {
    const guard = e.model === "legacy_psp" ? legacyInputGuard(e.inputs) : null;
    if (guard) {
      issue("E10", `${path}/inputs/sizeOrDirectHours`, guard.message, subject);
      return { estimate, difference };
    }
    const definition = managedModels[e.model];
    const calculator = calculateVersionedModel(e.model, definition.version, e.model === "direct_hours" ? { sourceKind: "DIRECT", sourceFormula: null, ...e.inputs } : e.inputs);
    if (calculator.expectedEffortHours === null || calculator.commercialBufferHours === null || calculator.quotedEffortHours === null) throw new CalculatorInputError("NON_NUMERIC_OUTPUT", "Calculator must return numeric totals.");
    const totals: EstimateTotals = { expectedEffortHours: calculator.expectedEffortHours, contingencyHours: calculator.contingencyHours, commercialBufferHours: calculator.commercialBufferHours, quotedEffortHours: calculator.quotedEffortHours };
    const changed = (e.calculatorVersion !== undefined && e.calculatorVersion !== definition.version) || (e.calculated !== undefined && totalKeys.some(key => fixedDecimal(e.calculated![key], 6) !== fixedDecimal(totals[key], 6)));
    if (changed) issue("W3", path, "Accept recalculation with the current calculator and any shown phase redistribution.", subject);
    const weights = e.phaseAllocation.rows.map(row => row.value);
    const sum = weights.reduce((n, value) => n.plus(value), decimal("0"));
    const expected = decimal(totals.expectedEffortHours);
    let before = weights.map(w => fixedDecimal(w, 6)), after = before;
    if (e.phaseAllocation.mode === "PERCENT") {
      before = largestRemainderHours(e.calculated?.expectedEffortHours ?? totals.expectedEffortHours, weights);
      after = largestRemainderHours(totals.expectedEffortHours, weights);
    } else {
      const required = e.calculated ? decimal(e.calculated.expectedEffortHours) : changed ? sum : expected;
      if (!sum.equals(required)) issue("E8", `${path}/phaseAllocation`, "HOURS rows must match the source calculated total before redistribution.", subject);
      if (!sum.equals(expected) && changed) after = largestRemainderHours(totals.expectedEffortHours, weights);
      else if (!sum.equals(expected)) issue("E8", `${path}/phaseAllocation`, "HOURS rows must total recalculated expected effort.", subject);
    }
    checkTransferAllocation(e, { ...context, expectedEffort: totals.expectedEffortHours, checkRows: false });
    const { allocationTargets } = definition.componentManifestJson;
    const target = allocationTargets[0]!.key;
    estimate = { calculator, totals, target, allocations: allocationPhases.map((phase, i) => ({ phase, hours: after[i]! })) };
    validateEstimateValues({ totals, components: calculator.components, allocationTargets,
      allocations: estimate.allocations.map(a => ({ allocationTargetKey: target, phaseId: String(a.phase), basisType: "HOURS", basisValue: a.hours, resolvedHours: a.hours })) });

    if (changed) difference = { ref, oldVersion: e.calculatorVersion ?? null, newVersion: definition.version, before: e.calculated ?? null, after: totals,
      allocations: e.phaseAllocation.rows.map((row, i) => ({ phase: row.phase, beforeHours: before[i]!, afterHours: after[i]! })) };
  } catch (error) {
    // Calculator rejection is E10; allocation/estimate reconciliation is E8.
    const code = error && typeof error === "object" && "name" in error ? error.name : "";
    issue(code === "CalculatorInputError" ? "E10" : "E8", path, error instanceof Error ? error.message : "Invalid estimate.", subject);
  }
  return { estimate, difference };
}

/** Scan syntax-validated JSON once, keeping decoded member names local to each object. */
function duplicateProperty(content: string): string | null {
  const stack: (Set<string> | null)[] = [];
  for (let i = 0; i < content.length; i++) {
    const char = content[i];
    if (char === "{") stack.push(new Set());
    else if (char === "[") stack.push(null);
    else if (char === "}" || char === "]") stack.pop();
    else if (char === '"') {
      const start = i;
      let escaped = false;
      while (++i < content.length && content[i] !== '"') if (content[i] === "\\") { escaped = true; i++; }
      let next = i + 1;
      while (content[next] === " " || content[next] === "\t" || content[next] === "\r" || content[next] === "\n") next++;
      if (content[next] !== ":") continue;
      const key: string = escaped ? JSON.parse(content.slice(start, i + 1)) : content.slice(start + 1, i), keys = stack.at(-1)!;
      if (keys.has(key)) return key;
      keys.add(key);
    }
  }
  return null;
}

/** JSON is inspected iteratively BEFORE the recursive contract, including hostile depths. */
export function analyzeProjectTransfer(content: string, sha256: string, options: { code?: string; name?: string; existingCodes?: readonly string[]; estimates?: "all" | "none"; projectIdentity?: "create" | "refresh"; maxIssues?: number } = {}): TransferAnalysis {
  const result: TransferAnalysis = { sha256, project: null, sourceFormatVersion: null,
    counts: { scopeItems: 0, groups: 0, workPackages: 0, estimates: 0, phases: 0, resourceTypes: 0, tags: 0, dimensions: 0, dimensionValues: 0, resourceAssignments: 0 },
    hoursPerPhase: [], calculationDifferences: [], errors: [], warnings: [], truncatedIssueCount: 0, reviewNotes: undefined, rationales: [], changeSet: undefined, plan: null };
  // Unvalidated collection lengths must never enlarge syntax/schema diagnostics.
  let issue = transferIssueCollector(result, Math.min(options.maxIssues ?? MAX_TRANSFER_ISSUES, MAX_TRANSFER_ISSUES));
  if (new TextEncoder().encode(content).length > PROJECT_TRANSFER_LIMITS.maxBytes) { issue("E13", "/", "File exceeds 10 MiB."); return result; }
  if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(content)) { issue("E1", "/", "Lone Unicode surrogates are not supported."); return result; }
  let raw: unknown;
  try { raw = JSON.parse(content); } catch { issue("E1", "/", "File must be valid JSON."); return result; }
  if (transferJsonBudgetExceeded(raw)) { issue("E13", "/budget", "File exceeds its JSON value count, array length or nesting limit."); return result; }
  const duplicate = duplicateProperty(content);
  if (duplicate !== null) { issue("E1", "/", `Duplicate property ${JSON.stringify(duplicate)} in an object.`); return result; }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) { issue("E1", "/", "File must contain a project transfer object."); return result; }
  const object = raw as Record<string, unknown>;
  for (const kind of ["scope", "phases"] as const) {
    const root = object[kind];
    const roots = kind === "scope" ? root ? [root] : [] : Array.isArray(root) ? root : [];
    type TreeEntry = { value: unknown; depth: number; path: string };
    const stack: Iterator<TreeEntry>[] = [(function* () { for (const value of roots) yield { value, depth: 1, path: `/${kind}` }; })()];
    let count = 0;
    while (stack.length) {
      const next = stack.at(-1)!.next();
      if (next.done) { stack.pop(); continue; }
      const { value, depth, path } = next.value;
      count++;
      if (depth > PROJECT_TRANSFER_LIMITS.maxDepth || count > (kind === "scope" ? PROJECT_TRANSFER_LIMITS.maxScopeItems : PROJECT_TRANSFER_LIMITS.maxPhases)) { issue("E13", "/", `${kind} exceeds its count or depth limit (depth 64, 5,000 items, 1,000 phases).`); return result; }
      if (!value || typeof value !== "object") continue;
      const node = value as Record<string, unknown>;
      if (kind === "scope" && ((node.type === "GROUP" && ("estimate" in node || "resources" in node)) || (node.type === "WORK_PACKAGE" && "children" in node) || (depth === 1 && node.type !== "GROUP"))) issue("E7", path, "Use a GROUP root; groups cannot own estimates/resources and work packages must be leaves.", typeof node.ref === "string" ? `scope:${node.ref}` : path);
      if (Array.isArray(node.children)) {
        const children = node.children;
        stack.push((function* () { for (let i = 0; i < children.length; i++) yield { value: children[i], depth: depth + 1, path: `${path}/children/${i}` }; })());
      }
    }
  }
  const hasProjectObject = object.project && typeof object.project === "object" && !Array.isArray(object.project);
  const fileProject = hasProjectObject ? object.project as Record<string, unknown> : {};
  const effective = { code: options.code ?? fileProject.code, name: options.name ?? fileProject.name };
  if (typeof effective.code === "string" && typeof effective.name === "string") result.project = { code: effective.code, name: effective.name };
  const identity = options.projectIdentity === "refresh" ? { success: true as const, data: effective as { code: string; name: string } } : projectIdentitySchema.safeParse(effective);
  if (identity.success) result.project = identity.data;
  else for (const error of identity.error.issues) issue("E2", pointer(["project", ...error.path]), error.message);
  // Only effective project identity is used; overrides can repair invalid file identity.
  if (raw && typeof raw === "object" && !Array.isArray(raw)) raw = { ...object, project: hasProjectObject ? { ...fileProject, ...(identity.success ? identity.data : effective) } : object.project };
  // Admission has already bounded depth to 160. Keep one mutable path and only
  // serialize it for actual errors, rather than allocating strings for every value.
  const textPath: PropertyKey[] = [];
  function checkText(value: unknown, subject?: string): void {
    if (typeof value === "string") {
      if (/\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value)) {
        const path = pointer(textPath);
        issue((path === "/project/code" || path === "/project/name") && options.projectIdentity !== "refresh" ? "E2" : "E1", path, "Text must contain valid Unicode without NUL characters.", subject ?? path);
      }
    } else if (value && typeof value === "object") {
      const namespace = textPath[0] === "scope" ? "scope" : textPath[0] === "phases" ? "phase" : null;
      const owner = namespace && "ref" in value && typeof value.ref === "string" ? `${namespace}:${value.ref}` : subject;
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) { textPath.push(i); checkText(value[i], owner); textPath.pop(); }
      } else for (const key in value) { textPath.push(key); checkText((value as Record<string, unknown>)[key], owner); textPath.pop(); }
    }
  }
  checkText(raw);
  const parsed = parseProjectTransferDocument(raw);
  if (!parsed.success) {
    for (const error of parsed.issues) {
      const path = pointer(error.path);
      const rule = (path === "/project/code" || path === "/project/name") && options.projectIdentity !== "refresh" ? "E2" : path.includes("commercialBufferRate") || error.message.includes("externalSource") ? "E9"
        : /\/(startDate|finishDate)$/.test(path) ? "E11"
        : path.includes("/resources/") && (/\/(percent|phase)$/.test(path) || error.code === "custom") ? "E12" : "E1";
      const namespace = error.path[0] === "scope" ? "scope" : error.path[0] === "phases" ? "phase" : null;
      let cursor: unknown = raw, subject = path;
      for (const part of error.path) {
        if (namespace && cursor && typeof cursor === "object" && "ref" in cursor && typeof cursor.ref === "string") subject = `${namespace}:${cursor.ref}`;
        cursor = cursor && typeof cursor === "object" ? (cursor as Record<PropertyKey, unknown>)[part] : undefined;
      }
      if (namespace && cursor && typeof cursor === "object" && "ref" in cursor && typeof cursor.ref === "string") subject = `${namespace}:${cursor.ref}`;
      issue(rule, path, error.message, subject);
    }
    if (parsed.truncated) markTransferIssuesTruncated(result);
    return result;
  }
  if (result.errors.length) return result;
  issue = transferIssueCollector(result, options.maxIssues);
  const doc = parsed.document;
  result.sourceFormatVersion = parsed.sourceFormatVersion; result.reviewNotes = doc.reviewNotes; result.changeSet = doc.changeSet;
  if (parsed.sourceFormatVersion === "1.0") issue("W6", "/formatVersion", "This file uses intake format 1.0.");
  if (options.projectIdentity !== "refresh" && options.existingCodes?.some(code => normalizeControlledName(code) === normalizeControlledName(result.project!.code))) issue("E2", "/project/code", "Project code already exists.");
  const phases = flatten(doc.phases ?? [], "/phases");
  // The union's children are present only on GROUP; placement is still a single tree.
  const items = flatten<TransferScopeItem & { children?: TransferScopeItem[] }>(doc.scope ? [doc.scope] : [], "/scope", true);
  const resources = doc.resourceTypes ?? [], tags = doc.tags ?? [], dimensions = doc.dimensions ?? [];
  const phaseByRef = new Map<string, number>(), itemRefs = new Set<string>();
  phases.forEach((phase, index) => {
    if (phaseByRef.has(phase.data.ref)) issue("E3", `${phase.path}/ref`, "Duplicate phase ref.", `phase:${phase.data.ref}`);
    phaseByRef.set(phase.data.ref, index);
    const p = phase.data;
    if (p.startDate?.startsWith("0000-") || p.finishDate?.startsWith("0000-")) issue("E11", phase.path, "Dates must use a calendar year from 0001 to 9999.", `phase:${p.ref}`);
    if (p.startDate && p.finishDate && p.finishDate < p.startDate) issue("E11", phase.path, "Finish date precedes start date.", `phase:${p.ref}`);
  });
  items.forEach(item => {
    if (itemRefs.has(item.data.ref)) issue("E3", `${item.path}/ref`, "Duplicate scope ref.", `scope:${item.data.ref}`);
    itemRefs.add(item.data.ref);
  });
  // Repeated dimension keys/labels occur across arrays; normalization is pure.
  // Bound this per-analysis cache independently of the total JSON value budget.
  const normalizedNames = new Map<string, string>();
  function normalizedName(value: string): string {
    const cached = normalizedNames.get(value);
    if (cached !== undefined) return cached;
    const normalized = normalizeControlledName(value);
    if (normalizedNames.size < PROJECT_TRANSFER_LIMITS.maxArrayLength) normalizedNames.set(value, normalized);
    return normalized;
  }
  function vocabulary<T>(rows: readonly T[], describe: (value: T, index: number) => { unique: string; display: string[]; path: string }) {
    const unique = new Set<string>();
    let normalized: Set<string>[] | undefined;
    for (let i = 0; i < rows.length; i++) {
      // Once bounded diagnostic tracking stops, the preview is blocked and its
      // remaining issue count is explicitly unknown. Do not validate more rows.
      if (result.omittedIssueCountUnknown) return;
      const row = describe(rows[i]!, i);
      normalized ??= row.display.map(() => new Set<string>());
      if (unique.has(row.unique)) issue("E5", row.path, "Duplicate stored vocabulary key or tag name.");
      unique.add(row.unique);
      row.display.forEach((value, i) => {
        const key = normalizedName(value);
        if (options.estimates !== "none" && normalized![i]!.has(key)) issue("W1", row.path, "Vocabulary labels or keys collide after normalisation.");
        normalized![i]!.add(key);
      });
    }
  }
  vocabulary(resources, (r, i) => ({ unique: r.key, display: [r.key, r.name], path: `/resourceTypes/${i}` }));
  vocabulary(tags, (t, i) => ({ unique: pair(t.category, storedTagName(t.name)), display: [pair(normalizedName(t.category), normalizedName(t.name))], path: `/tags/${i}` }));
  vocabulary(dimensions, (d, i) => ({ unique: d.key, display: [d.key, d.name], path: `/dimensions/${i}` }));
  for (const [i, d] of dimensions.entries()) {
    vocabulary(d.values, (v, j) => ({ unique: v.key, display: [v.key, v.label], path: `/dimensions/${i}/values/${j}` }));
    if (result.omittedIssueCountUnknown) return result;
  }
  if (result.omittedIssueCountUnknown) return result;
  // D-208: department names are matched exactly (trimmed); a near-duplicate is a warning, never merged.
  vocabulary(doc.departments ?? [], (d, i) => ({ unique: d.name.trim(), display: [d.name], path: `/departments/${i}` }));
  if (result.omittedIssueCountUnknown) return result;
  const departmentNames = doc.departments ? new Set(doc.departments.map(d => d.name.trim())) : null;
  const resourceByKey = new Map(resources.map((r, i) => [r.key, i]));
  const tagByKey = new Map(tags.map((t, i) => [pair(t.category, t.name), i]));
  const dimensionByKey = new Map(dimensions.map((d, i) => [d.key, i]));
  const valueByKey = dimensions.map(d => new Map(d.values.map((v, i) => [v.key, i])));
  const parentPhases = new Set(phases.filter(p => p.parent !== null).map(p => p.parent!));
  function phaseRef(ref: string, path: string, subject: string) {
    const index = phaseByRef.get(ref);
    if (index === undefined) issue("E4", path, `Unknown phase ref ${ref}.`, subject);
    else if (options.estimates !== "none" && parentPhases.has(index)) issue("W2", path, `Uses parent phase ${ref}.`, subject);
    return index ?? -1;
  }
  const beforeTotals = phases.map(() => decimal("0")), afterTotals = phases.map(() => decimal("0"));
  const outlineCodes = new Set<string>();
  const resolved: ResolvedItem[] = items.map(item => {
    const data = item.data, subject = `scope:${data.ref}`;
    if (options.estimates !== "none" && data.outlineCode) { if (outlineCodes.has(data.outlineCode)) issue("W4", `${item.path}/outlineCode`, "Duplicate outline code.", subject); outlineCodes.add(data.outlineCode); }
    const selectedTagSet = new Set<number>(), selectedValueSet = new Set<string>(), selectedDimensions = new Set<number>();
    const selectedTags: number[] = [], selectedValues: { dimension: number; value: number }[] = [];
    for (const [i, tag] of (data.tags ?? []).entries()) {
      const index = tagByKey.get(pair(tag.category, tag.name));
      if (index === undefined) issue("E4", `${item.path}/tags/${i}`, `Unknown tag category ${JSON.stringify(tag.category)} and name ${JSON.stringify(tag.name)} (must match exactly).`, subject);
      else { if (selectedTagSet.has(index)) issue("E6", `${item.path}/tags/${i}`, "Tag repeats on this item.", subject); selectedTagSet.add(index); selectedTags.push(index); }
    }
    for (const [i, entry] of (data.dimensionValues ?? []).entries()) {
      const dimension = dimensionByKey.get(entry.dimension), value = dimension === undefined ? undefined : valueByKey[dimension]!.get(entry.value);
      if (dimension === undefined || value === undefined) issue("E4", `${item.path}/dimensionValues/${i}`, `Unknown dimension ${JSON.stringify(entry.dimension)} or value key ${JSON.stringify(entry.value)}.`, subject);
      else {
        if ((selectedValueSet.has(pair(String(dimension), String(value))) || (selectedDimensions.has(dimension) && !dimensions[dimension]!.isMultiValue))) issue("E6", `${item.path}/dimensionValues/${i}`, "Repeated value or multiple values for a single-value dimension.", subject);
        selectedValueSet.add(pair(String(dimension), String(value))); selectedDimensions.add(dimension);
        selectedValues.push({ dimension, value });
      }
    }
    const resourceRows: ResolvedItem["resources"] = [];
    let estimate: ResolvedEstimate | null = null;
    if (data.type === "WORK_PACKAGE") {
      const department = transferDepartmentName(data);
      if (department && departmentNames && !departmentNames.has(department)) issue("E4", `${item.path}/discipline`, `Unknown Department/Expertise ${JSON.stringify(department)} (must match a departments entry exactly).`, subject);
      const pairs = new Set<string>();
      for (const [i, row] of (data.resources ?? []).entries()) {
        const path = `${item.path}/resources/${i}`, resourceType = resourceByKey.get(row.resourceType);
        if (resourceType === undefined) issue("E4", path, `Unknown resource type key ${JSON.stringify(row.resourceType)}.`, subject);
        const phase = row.phase == null ? null : phaseRef(row.phase, path, subject);
        const key = JSON.stringify([row.resourceType, row.phase ?? null]);
        if (pairs.has(key)) issue("E6", path, "Resource type and phase pair repeats.", subject);
        pairs.add(key);
        resourceRows.push({ resourceType: resourceType ?? -1, phase, assignmentUnits: row.percent == null ? null : fixedDecimal(decimal(row.percent).div(100), 4), sortOrder: i });
      }
      if (!data.estimate) { if (options.estimates !== "none") issue("W5", item.path, "Work package has no estimate; add one before creating a baseline.", subject); }
      else {
        const e = data.estimate, path = `${item.path}/estimate`;
        if (e.rationale) result.rationales.push({ ref: data.ref, rationale: e.rationale });
        const context = { ref: data.ref, path, phaseIndex: phaseByRef, parentPhases, issue, warnParent: options.estimates !== "none" };
        checkTransferAllocation(e, context);
        if (options.estimates !== "none") {
          const resolved = resolveTransferEstimate(e, context);
          estimate = resolved.estimate;
          if (resolved.difference) result.calculationDifferences.push(resolved.difference);
          estimate?.allocations.forEach((a, i) => { if (a.phase >= 0) {
            const before = resolved.difference?.allocations[i]?.beforeHours ?? a.hours;
            beforeTotals[a.phase] = beforeTotals[a.phase]!.plus(before); afterTotals[a.phase] = afterTotals[a.phase]!.plus(a.hours);
          } });
        }
      }
    }
    // Children are represented by placement, avoiding duplicated subtrees in the plan.
    const flatData = { ...data } as TransferScopeItem & { children?: TransferScopeItem[] };
    delete flatData.children;
    return { ...item, data: flatData, tags: selectedTags, values: selectedValues, resources: resourceRows, estimate };
  });
  if (!result.errors.some(e => e.rule === "E3")) {
    try {
      validateHierarchy(resolved.map(row => ({ id: row.data.ref, nodeType: row.data.type, parentId: row.parent === null ? null : resolved[row.parent]!.data.ref, lifecycleState: "ACTIVE" })));
      validatePhaseHierarchy(phases.map(row => ({ id: row.data.ref, parentPhaseId: row.parent === null ? null : phases[row.parent]!.data.ref })));
    } catch (error) { issue("E7", "/", error instanceof Error ? error.message : "Invalid hierarchy."); }
  }
  result.counts = { scopeItems: items.length, groups: items.filter(i => i.data.type === "GROUP").length, workPackages: items.filter(i => i.data.type === "WORK_PACKAGE").length,
    estimates: resolved.filter(i => i.estimate).length, phases: phases.length, resourceTypes: resources.length, tags: tags.length, dimensions: dimensions.length,
    dimensionValues: dimensions.reduce((n, d) => n + d.values.length, 0), resourceAssignments: resolved.reduce((n, i) => n + i.resources.length, 0) };
  result.hoursPerPhase = phases.map((p, i) => ({ ref: p.data.ref, name: p.data.name, beforeHours: fixedDecimal(beforeTotals[i]!, 6), afterHours: fixedDecimal(afterTotals[i]!, 6) }));
  if (result.errors.length === 0) result.plan = { document: doc, phases, items: resolved };
  return result;
}
