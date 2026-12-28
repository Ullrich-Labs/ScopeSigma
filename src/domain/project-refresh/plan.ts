import { PRODUCT_NAME } from "@/shared/product-name";
import type { ProjectTransferDocument, TransferEstimate } from "@/contracts/project-transfer";
import { PROJECT_TRANSFER_LIMITS } from "@/contracts/project-transfer";
import { decimal, fixedDecimal } from "@/domain/decimal";
import { checkTransferAllocation, resolveTransferEstimate, type TransferAnalysis } from "@/domain/project-transfer/analyze";
import { transferIssueCollector } from "@/domain/project-transfer/issues";
import { normalizeControlledName } from "@/domain/project-vocabulary";
import { checkBase, checkIdentity } from "./identity";
import { candidateRetired, mergeContext, mergeScopeRow, removedSubtrees } from "./merge";
import { mergeOrder, orderConflict, reordered, storedOrderKeys } from "./order";
import { classifyPhase, classifyScope, summarize } from "./classify";
import { validateCandidate } from "./validate";
import { addImplicitDepartments, mergeVocabulary, validateRetiredAssociations } from "./vocabulary";
import { allocationHours, equal, estimateEqual, estimateInputsEqual, numeric, phaseMap, phaseUnits, scopeMap, scopeSemantic, totalKeys } from "./units";
import type { CandidateScope, Flat, RefreshAnalysis, RefreshIdentity, Resolutions, ScopeData } from "./types";

export function refreshIssueLimit(document?: unknown) {
  const doc = document && typeof document === "object" ? document as Record<string, unknown> : {};
  const rows = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
  if (rows(doc.dimensions).length > PROJECT_TRANSFER_LIMITS.maxArrayLength) return refreshIssueLimit();
  return 4 * PROJECT_TRANSFER_LIMITS.maxScopeItems + 2 * PROJECT_TRANSFER_LIMITS.maxPhases + rows(doc.resourceTypes).length + rows(doc.tags).length
    + rows(doc.dimensions).reduce<number>((n, d) => n + 1 + rows(d && typeof d === "object" ? (d as Record<string, unknown>).values : null).length, 0) + 500;
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const hours = (value: Parameters<typeof fixedDecimal>[0]) => decimal(fixedDecimal(value, 6)).toFixed();
export function planProjectRefresh(input: { file: TransferAnalysis; base: ProjectTransferDocument; local: ProjectTransferDocument; identity: RefreshIdentity; resolutions?: Resolutions; source?: ProjectTransferDocument["source"] }): RefreshAnalysis {
  const { file: analysis, base, local, identity } = input, submitted = input.resolutions ?? {}, file = analysis.plan?.document;
  const result: RefreshAnalysis = { source: file?.source ?? input.source, sha256: analysis.sha256, baseSequence: (file?.source ?? input.source)?.changeSequence ?? 0, observedSequence: local.source?.changeSequence ?? 0,
    sourceFormatVersion: analysis.sourceFormatVersion, baseReceipt: identity.baseReceipt, changes: [], keptLocalChanges: [], conflicts: [], resolutions: {}, ignoredResolutions: [],
    totals: { before: {}, after: {} }, hoursPerPhase: [], counts: {}, noChanges: true, calculationDifferences: [], errors: [], warnings: [], truncatedIssueCount: 0,
    reviewNotes: analysis.reviewNotes, rationales: analysis.rationales, changeSet: analysis.changeSet,
    plan: { vocabulary: {}, phases: [], scope: [], estimates: [], phaseRefs: [] } };
  const issue = transferIssueCollector(result, file ? refreshIssueLimit(file) : refreshIssueLimit() + analysis.counts.resourceTypes + analysis.counts.tags + analysis.counts.dimensions + analysis.counts.dimensionValues);
  for (const i of [...analysis.errors, ...analysis.warnings]) {
    const subject = i.id.slice(i.rule.length + 1), messages = i.messages.length ? i.messages : [i.message];
    for (const message of messages) issue(i.rule, i.path, message, subject);
    for (const path of i.paths) issue(i.rule, path, messages[0]!, subject);
  }
  const copiedIssues = new Map([...result.errors, ...result.warnings].map(i => [i.id, i]));
  for (const original of [...analysis.errors, ...analysis.warnings]) {
    const copy = copiedIssues.get(original.id);
    if (copy && original.truncatedMessageCount) {
      copy.truncatedMessageCount += original.truncatedMessageCount;
      copy.message = copy.messages.join(" ") + ` and ${copy.truncatedMessageCount} more distinct messages.`;
    }
  }
  result.truncatedIssueCount += analysis.truncatedIssueCount;
  if (analysis.omittedIssueCountUnknown) result.omittedIssueCountUnknown = true;
  if (!file) { checkBase({ ...local, source: input.source }, result.observedSequence, identity, issue); return result; }
  checkBase(file, result.observedSequence, identity, issue);
  if (result.errors.some(e => e.rule === "E14")) return result;
  const classes = checkIdentity(file, base, local, identity, analysis.sha256, issue);
  const b = scopeMap(base), l = scopeMap(local), f = scopeMap(file), bp = phaseMap(base), lp = phaseMap(local), fp = phaseMap(file);
  const scopeIdentity = new Map(identity.scope.map(s => [s.ref, s])), phaseIdentity = new Map(identity.phases.map(p => [p.ref, p]));
  for (const [ref, row] of l) row.sortOrder = scopeIdentity.get(ref)?.sortOrder ?? row.sortOrder;
  for (const [ref, row] of lp) row.sortOrder = phaseIdentity.get(ref)?.sortOrder ?? row.sortOrder;
  const orderChanges = new Set<string>();
  const ctx = mergeContext(result, submitted), subtrees = removedSubtrees(b, l, f, identity, ctx);
  const vocabulary = mergeVocabulary(file, local, issue, result.changes); result.plan.vocabulary = vocabulary.added;
  const scope = new Map<string, CandidateScope>([...l].map(([ref, row]) => [ref, { ...row, data: { ...row.data }, lifecycleState: "ACTIVE" }]));
  for (const row of candidateRetired(identity)) scope.set(row.data.ref, row);
  const phases = new Map([...lp].map(([ref, row]) => [ref, { ...row, data: { ...row.data } }]));
  for (const [ref, row] of fp) {
    if (classes.get(ref) === "new") { phases.set(ref, { ...row, data: { ...row.data } }); continue; }
    const localRow = lp.get(ref); if (!localRow) continue;
    const baseRow = bp.get(ref), bu = baseRow ? phaseUnits(baseRow) : {}, lu = phaseUnits(localRow), fu = phaseUnits(row), values: Record<string, unknown> = {};
    if (row.data.endsWithMilestone === undefined) fu.endsWithMilestone = baseRow ? bu.endsWithMilestone : lu.endsWithMilestone;
    if (row.data.milestoneLabel === undefined) fu.milestoneLabel = baseRow ? bu.milestoneLabel : lu.milestoneLabel;
    for (const key of Object.keys(fu)) values[key] = ctx.unit("phase", ref, row.data.name, row.path, key, bu[key], lu[key], fu[key], !!baseRow);
    const dates = values.dates as (string | null)[], external = values.external as (string | null)[];
    phases.set(ref, { ...localRow, path: row.path, parent: values.parent as string | null, data: { ref, name: values.name as string, phaseCode: values.phaseCode as string | null,
      externalSource: external[0], externalId: external[1], startDate: dates[0], finishDate: dates[1], workingDurationMinutes: values.workingDurationMinutes as string | null,
      calendarName: values.calendarName as string | null, notes: values.notes as string | null,
      endsWithMilestone: values.endsWithMilestone as boolean, milestoneLabel: values.milestoneLabel as string | null } });
  }
  for (const ref of bp.keys()) if (!fp.has(ref) && phaseIdentity.get(ref)?.lifecycleState !== "RETIRED") issue("E19", "/phases", "Refresh cannot remove a phase present at the base.", `phase:${ref}`);
  for (const [ref, row] of f) {
    const kind = classes.get(ref);
    if (kind === "new") { scope.set(ref, { ...row, data: { ...row.data }, lifecycleState: "ACTIVE" }); continue; }
    if (kind === "retired-after-base") {
      if (!equal(scopeSemantic(row), statedSemantic(row, b.get(ref)!)) || !estimateEqual(row.data.estimate, b.get(ref)!.data.estimate)) issue("W9", row.path, `File changes are ignored because this item was retired in ${PRODUCT_NAME} after the export.`, `scope:${ref}`);
      continue;
    }
    const localRow = l.get(ref); if (!localRow) continue;
    scope.set(ref, mergeScopeRow(b.get(ref), localRow, row, ctx, identity, issue));
  }
  const fileByLocalParent = new Map<string, Flat<ScopeData>[]>();
  for (const [ref, row] of f) {
    const parent = l.get(ref)?.parent;
    if (parent) { const rows = fileByLocalParent.get(parent) ?? []; rows.push(row); fileByLocalParent.set(parent, rows); }
  }
  const retired = new Set<string>();
  for (const subtree of subtrees) {
    if (subtree.conflictId && submitted[subtree.conflictId] !== "FILE") continue;
    for (const ref of subtree.members) { scope.get(ref)!.lifecycleState = "RETIRED"; retired.add(ref); ctx.origins.set(`scope:${ref}:existence`, subtree.conflictId ?? "FILE"); }
    for (const member of subtree.members) for (const row of fileByLocalParent.get(member) ?? []) {
      const target = scope.get(row.data.ref); if (target?.lifecycleState === "ACTIVE") { target.parent = row.parent; ctx.origins.set(`scope:${row.data.ref}:parent`, subtree.conflictId ?? "FILE"); }
    }
    const effort = subtree.members.reduce((n, ref) => n.plus(l.get(ref)?.data.estimate?.calculated?.expectedEffortHours ?? "0"), decimal("0"));
    issue("W7", l.get(subtree.root)!.path, `Retires ${count(subtree.members.length, "item")} (${hours(effort)} expected hours), including ${count(subtree.additions.length, `${PRODUCT_NAME} addition`)}. Retirement is terminal.`, `scope:${subtree.root}`);
  }
  if (retired.size) {
    const work = [...retired].filter(ref => l.get(ref)!.data.type === "WORK_PACKAGE"), effort = work.reduce((n, ref) => n.plus(l.get(ref)?.data.estimate?.calculated?.expectedEffortHours ?? "0"), decimal("0"));
    issue("W7", "/summary", `Retires ${count(retired.size, "item")} (${count(work.length, "work package")}, ${hours(effort)} expected hours, ${fixedDecimal(decimal(String(retired.size)).times(100).div(l.size || 1), 2)} % of active scope). Retirement is terminal.`);
    result.counts.retiredItems = retired.size; result.counts.retiredWorkPackages = work.length;
  }
  function order<T extends { data: { ref: string }; parent: string | null; sortOrder: number; path: string; lifecycleState?: string }>(kind: "scope" | "phase", baseRows: Map<string, T>, localRows: Map<string, T>, fileRows: Map<string, T>, candidate: Map<string, T>) {
    const lists = (rows: Map<string, T>) => {
      const result = new Map<string | null, string[]>();
      for (const [ref, row] of rows) if (row.lifecycleState !== "RETIRED") result.set(row.parent, [...result.get(row.parent) ?? [], ref]);
      for (const list of result.values()) list.sort((a, b) => rows.get(a)!.sortOrder - rows.get(b)!.sortOrder || a.localeCompare(b));
      return result;
    };
    const bs = lists(baseRows), ls = lists(localRows), fs = lists(fileRows), cs = lists(candidate);
    for (const parent of new Set([...ls.keys(), ...fs.keys()])) {
      const bl = bs.get(parent) ?? [], ll = ls.get(parent) ?? [], fl = fs.get(parent) ?? [], members = cs.get(parent) ?? [], ref = parent ?? `${kind}-root`, id = `C:children:${ref}`;
      const conflict = orderConflict(bl, ll, fl), governedBy = ctx.governed.get(id);
      if (conflict) ctx.conflict({ id, subject: { kind: "children", ref, title: ref, path: `/${kind}/children` }, unit: "children", base: bl, local: ll, file: fl, ...(governedBy ? { governedBy } : {}) });
      const choice = governedBy && submitted[governedBy] === "FILE" ? "FILE" : submitted[id];
      const useFile = conflict ? choice === "FILE" : reordered(bl, fl) && !reordered(bl, ll);
      const merged = mergeOrder(useFile ? fl : ll, useFile ? ll : fl, members), keys = storedOrderKeys(ll, merged, new Map(ll.map(ref => [ref, localRows.get(ref)!.sortOrder])));
      const memberSet = new Set(members), localSet = new Set(ll);
      if (!equal(ll.filter(id => memberSet.has(id)), merged.filter(id => localSet.has(id)))) orderChanges.add(`${kind}:${ref}`);
      for (const [ref, key] of keys) candidate.get(ref)!.sortOrder = key;
      ctx.origins.set(`children:${ref}`, conflict && useFile ? id : "FILE");
      if (!useFile && reordered(bl, ll) && !reordered(bl, fl)) result.keptLocalChanges.push({ kind, ref, unit: "children", base: bl, local: ll });
    }
  }
  order("scope", b, l, f, scope); order("phase", bp, lp, fp, phases);
  ctx.normalize(issue);
  const phaseRefs = [...phases.keys()]; result.plan.phaseRefs = phaseRefs;
  const phaseIndex = new Map(phaseRefs.map((ref, index) => [ref, index])), parentPhases = new Set([...phases.values()].filter(p => p.parent !== null).map(p => phaseIndex.get(p.parent!)!));
  const localEstimateIdentity = new Map(identity.localEstimates.filter(e => e.lifecycleState === "ACTIVE").map(e => [e.scopeRef, e]));
  
  const byScope = <T extends { scopeRef: string }>(rows: T[]) => {
    const result = new Map<string, T[]>();
    for (const row of rows) { const group = result.get(row.scopeRef) ?? []; group.push(row); result.set(row.scopeRef, group); }
    return result;
  };
  const allocations = byScope(identity.allocations), resources = byScope(identity.resources);
  const writtenEstimates = new Set<string>();
  for (const [ref, row] of scope) if (row.lifecycleState === "ACTIVE" && row.data.estimate && (!l.get(ref)?.data.estimate || !estimateEqual(row.data.estimate, l.get(ref)!.data.estimate))) writtenEstimates.add(ref);
  for (const [ref, row] of f) if (row.data.estimate) {
    const estimate = row.data.estimate, written = writtenEstimates.has(ref);
    const compared = written ? undefined : [b.get(ref)?.data.estimate, l.get(ref)?.data.estimate].find(side => estimateInputsEqual(estimate, side));
    // Written efforts come from resolution; unused files use matching stored inputs.
    const expectedEffort = written ? undefined : compared ? compared.calculated?.expectedEffortHours : estimate.calculated?.expectedEffortHours;
    checkTransferAllocation(estimate, { ref, path: `${row.path}/estimate`, phaseIndex, parentPhases, issue, warnParent: false, expectedEffort });
  }
  const estimateLabels = new Map<string, string[]>();
  for (const [ref, row] of scope) {
    const prior = l.get(ref), original = f.get(ref), current = localEstimateIdentity.get(ref), estimate = row.data.estimate;
    if (row.lifecycleState === "RETIRED") {
      if (retired.has(ref) && current) result.plan.estimates.push({ kind: "estimate", ref, id: current.id, baseRevisionId: current.revisionId, revisionNumber: current.revisionNumber + 1, retired: true, target: null, allocationPins: (allocations.get(ref) ?? []).map(a => a.pin) });
      continue;
    }
    if (row.parent && scope.get(row.parent)?.lifecycleState === "RETIRED" && original && (!prior || row.parent !== prior.parent)) issue("E20", row.path, `A new or moved item cannot be placed under a parent retired in ${PRODUCT_NAME}.`, `scope:${ref}`);
    if (!estimate && prior?.data.estimate) issue("E19", row.path, "Refresh cannot remove an active estimate from a work package that stays.", `scope:${ref}`);
    if (!prior && row.data.type === "WORK_PACKAGE" && !estimate) issue("W5", row.path, "Work package has no estimate; add one before creating a baseline.", `scope:${ref}`);
    if (original?.data.estimate && b.get(ref)?.data.estimate && estimateEqual(original.data.estimate, b.get(ref)!.data.estimate)) {
      const before = b.get(ref)!.data.estimate!;
      if (original.data.estimate.calculated && totalKeys.some(k => numeric(original.data.estimate!.calculated![k]) !== numeric(before.calculated?.[k]))) issue("W11", `${row.path}/estimate`, "The file left the estimate unchanged; stored base totals are kept rather than the edited calculated values.", `scope:${ref}`);
    }
    const written = estimate && writtenEstimates.has(ref);
    if (written) {
      checkTransferAllocation(estimate, { ref, path: `${row.path}/estimate`, phaseIndex, parentPhases, issue, warnParent: false });
      const resolved = resolveTransferEstimate(estimate, { ref, path: `${row.path}/estimate`, phaseIndex, parentPhases, issue });
      const previous = prior?.data.estimate;
      const calculator = resolved.estimate?.calculator;
      if (resolved.estimate && calculator && !resolved.difference && previous?.model === calculator.calculatorFamily
        && previous.calculatorVersion && previous.calculatorVersion !== calculator.calculatorVersion) {
        issue("W3", `${row.path}/estimate`, "Accept recalculation with the current calculator and any shown phase redistribution.", `scope:${ref}`);
        const before = new Map(allocationHours(previous, previous).map(a => [a.phase, a.value]));
        const after = new Map(resolved.estimate.allocations.map(a => [phaseRefs[a.phase]!, a.hours]));
        resolved.difference = { ref, oldVersion: previous.calculatorVersion, newVersion: calculator.calculatorVersion, before: previous.calculated ?? null, after: resolved.estimate.totals,
          allocations: [...new Set([...before.keys(), ...after.keys()])].sort().map(phase => ({ phase, beforeHours: fixedDecimal(before.get(phase) ?? "0", 6), afterHours: fixedDecimal(after.get(phase) ?? "0", 6) })) };
      }
      if (resolved.difference) result.calculationDifferences.push(resolved.difference);
      if (resolved.estimate) {
        const target = resolved.estimate;
        for (const a of target.allocations) if (parentPhases.has(a.phase) && !(allocations.get(ref) ?? []).some(p => p.phase === phaseRefs[a.phase] && p.target === target.target && numeric(p.hours) === numeric(a.hours))) issue("W2", row.path, `Uses parent phase ${phaseRefs[a.phase]}.`, `scope:${ref}`);
        const pins = target.allocations.map(a => current ? (allocations.get(ref) ?? []).find(p => p.target === target.target && p.phase === phaseRefs[a.phase] && p.basisType === "HOURS" && numeric(p.basisValue) === numeric(a.hours) && numeric(p.hours) === numeric(a.hours))?.pin ?? null : null);
        result.plan.estimates.push({ kind: "estimate", ref, id: current?.id ?? null, baseRevisionId: current?.revisionId ?? null, revisionNumber: current ? current.revisionNumber + 1 : 1, retired: false, target, allocationPins: pins });
        row.data = { ...row.data, estimate: { model: target.calculator.calculatorFamily, calculatorVersion: target.calculator.calculatorVersion, inputs: target.calculator.inputs,
          phaseAllocation: { mode: "HOURS", rows: target.allocations.map(a => ({ phase: phaseRefs[a.phase]!, value: a.hours })) }, calculated: target.totals } as TransferEstimate };
        estimateLabels.set(ref, [prior?.data.estimate ? "RE_ESTIMATED" : "ESTIMATE_ADDED", ...(resolved.difference ? ["RECALCULATED"] : [])]);
      }
    }
    if (prior && !written && estimate && !estimateEqual(estimate, prior.data.estimate)) row.data.estimate = prior.data.estimate;
  }
  const localMoves = [...l].filter(([ref, row]) => b.has(ref) && b.get(ref)!.parent !== row.parent).map(([ref]) => ref);
  addImplicitDepartments(file, scope, vocabulary, issue, result.changes);
  validateCandidate(scope, phases, vocabulary.merged, localMoves, issue);
  validateRetiredAssociations(scope, l, vocabulary.merged, issue);
  const phaseNames = new Set([...lp.values()].map(p => normalizeControlledName(p.data.name))), phaseCodes = new Set([...lp.values()].map(p => p.data.phaseCode));
  const externalPairs = new Set([...lp.values()].map(p => JSON.stringify([p.data.externalSource, p.data.externalId])));
  for (const [ref, row] of phases) {
    const prior = lp.get(ref), change = classifyPhase(ref, prior, row, ctx); if (!change) continue;
    if (change.labels.includes("RESORTED")) change.sortKeyOnly = !orderChanges.has(`phase:${row.parent ?? "phase-root"}`);
    result.changes.push(change); const id = phaseIdentity.get(ref);
    result.plan.phases.push({ kind: "phase", ref, id: id?.id ?? null, baseRevisionId: id?.revisionId ?? null, revisionNumber: id ? id.revisionNumber + 1 : 1, target: row });
    if (!prior && (phaseNames.has(normalizeControlledName(row.data.name)) || (row.data.phaseCode != null && phaseCodes.has(row.data.phaseCode)) || (row.data.externalSource != null && externalPairs.has(JSON.stringify([row.data.externalSource, row.data.externalId]))))) issue("W8", row.path, "New phase resembles an existing phase. Confirm these are different phases, or keep its existing ref.", `phase:${ref}`);
  }
  const absentLocal = [...l].filter(([ref]) => !f.has(ref)).map(([, row]) => row);
  const absentTitles = new Set(absentLocal.map(row => normalizeControlledName(row.data.title))), absentCodes = new Set(absentLocal.map(row => row.data.outlineCode));
  const outlineCounts = new Map<string, number>();
  for (const row of scope.values()) if (row.lifecycleState === "ACTIVE" && row.data.outlineCode) outlineCounts.set(row.data.outlineCode, (outlineCounts.get(row.data.outlineCode) ?? 0) + 1);
  for (const [ref, row] of scope) {
    const prior = l.get(ref); if (!prior && row.lifecycleState === "RETIRED") continue;
    const changedScope = !prior || retired.has(ref) || !equal(scopeSemantic(prior), scopeSemantic(row)) || prior.sortOrder !== row.sortOrder;
    const change = classifyScope(ref, prior, row, ctx, estimateLabels.get(ref) ?? []);
    if (change) { if (change.labels.includes("RESORTED")) change.sortKeyOnly = !orderChanges.has(`scope:${row.parent ?? "scope-root"}`); result.changes.push(change); }
    if (changedScope) {
      const id = scopeIdentity.get(ref), target = { ...row, data: { ...row.data } }; delete target.data.estimate;
      const pins = (row.data.resources ?? []).map(r => (resources.get(ref) ?? []).find(p => p.resourceType === r.resourceType && p.phase === (r.phase ?? null) && numeric(p.units) === (r.percent == null ? null : numeric(decimal(r.percent).div(100).toFixed())))?.pin ?? null);
      result.plan.scope.push({ kind: "scope", ref, id: id?.id ?? null, baseRevisionId: id?.revisionId ?? null, revisionNumber: id ? id.revisionNumber + 1 : 1, target, resourcePins: pins });
      if (row.lifecycleState === "ACTIVE") {
        for (const r of row.data.resources ?? []) if (r.phase && parentPhases.has(phaseIndex.get(r.phase)!) && !(prior?.data.resources ?? []).some(old => equal(old, r))) issue("W2", row.path, `Uses parent phase ${r.phase}.`, `scope:${ref}`);
        if (row.data.outlineCode && (outlineCounts.get(row.data.outlineCode) ?? 0) > 1 && row.data.outlineCode !== prior?.data.outlineCode) issue("W4", row.path, "Duplicate outline code.", `scope:${ref}`);
      }
    }
    if (!prior && row.lifecycleState === "ACTIVE" && ((row.data.outlineCode != null && absentCodes.has(row.data.outlineCode)) || absentTitles.has(normalizeControlledName(row.data.title)))) issue("W8", row.path, `New item resembles an item being retired or an active ${PRODUCT_NAME} item absent from the file. Confirm these are different items, or keep its existing ref.`, `scope:${ref}`);
  }
  if (result.plan.scope.length > 5000 || result.plan.estimates.length > 5000 || result.plan.phases.length > 1000) issue("E13", "/plan", "Refresh write set exceeds its revision limits.");
  const resourceMax = identity.resourceTypes.reduce((n, r) => Math.max(n, r.sortOrder), -1);
  if (resourceMax + (result.plan.vocabulary.resourceTypes?.length ?? 0) > 2147483647) issue("E22", "/resourceTypes", "Continued vocabulary sort order exceeds the 32-bit storage bound.");
  for (const d of result.plan.vocabulary.dimensions ?? []) {
    const maximum = identity.values.filter(v => v.dimension === d.key).reduce((n, v) => Math.max(n, v.sortOrder), -1);
    if (maximum + d.values.length > 2147483647) issue("E22", "/dimensions", "Continued dimension-value sort order exceeds the 32-bit storage bound.");
  }
  if ([...result.plan.scope, ...result.plan.phases, ...result.plan.estimates].some(w => w.revisionNumber > 2147483647)) issue("E22", "/plan", "A revision number exceeds the 32-bit storage bound.");
  summarize(result, l, scope, phases);
  return result;
}

/** An omitted work-package field does not state a value, so it cannot differ from the base there. */
function statedSemantic(file: Flat<ScopeData>, base: Flat<ScopeData>) {
  const semantic: Record<string, unknown> = scopeSemantic(base);
  if (file.data.type === "WORK_PACKAGE" && file.data.actualEffortHours === undefined) delete semantic.actualEffortHours;
  if (file.data.type === "WORK_PACKAGE" && file.data.completionPercent === undefined) delete semantic.completionPercent;
  if (file.data.type === "WORK_PACKAGE" && file.data.contractType === undefined) delete semantic.contractType;
  return semantic;
}
