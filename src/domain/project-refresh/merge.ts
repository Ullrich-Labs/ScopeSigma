import { PRODUCT_NAME } from "@/shared/product-name";
import type { transferIssueCollector } from "@/domain/project-transfer/issues";
import type { CandidateScope, Flat, RefreshAnalysis, RefreshConflict, RefreshIdentity, Resolutions, ScopeData } from "./types";
import type { ContractType } from "@/shared/enumerations";
import { equal, estimateEqual, scopeSemantic, scopeUnits, tagKey } from "./units";

export function mergeContext(result: RefreshAnalysis, submitted: Resolutions) {
  const origins = new Map<string, string>();
  const conflict = (value: Omit<RefreshConflict, "required">) => {
    const row = { ...value, required: true };
    result.conflicts.push(row); return row;
  };
  const governed = new Map<string, string>();
  function unit(kind: "scope" | "phase", ref: string, title: string, path: string, name: string, b: unknown, l: unknown, f: unknown, hasBase: boolean, same = equal, localChanged = false): unknown {
    const key = `${kind}:${ref}:${name}`, id = `C:${key}`;
    const fileBase = hasBase && same(f, b), localBase = hasBase && !localChanged && same(l, b);
    if (fileBase) {
      if (!localBase) result.keptLocalChanges.push({ kind, ref, unit: name, base: b ?? null, local: l ?? null });
      return l;
    }
    if (localBase) { origins.set(key, "FILE"); return f; }
    if (same(f, l)) return l;
    const governor = governed.get(id);
    conflict({ id, subject: { kind, ref, title, path }, unit: name, base: b ?? null, local: l ?? null, file: f ?? null, ...(governor ? { governedBy: governor } : {}) });
    const choice = governor && submitted[governor] === "FILE" ? "FILE" : submitted[id];
    if (choice === "FILE") { origins.set(key, governor && submitted[governor] === "FILE" ? governor : id); return f; }
    return l;
  }
  function normalize(issue: ReturnType<typeof transferIssueCollector>) {
    const byId = new Map(result.conflicts.map(c => [c.id, c]));
    for (const c of result.conflicts) c.required = !(c.governedBy && submitted[c.governedBy] === "FILE");
    for (const [id, choice] of Object.entries(submitted)) {
      const c = byId.get(id);
      if (c?.required) result.resolutions[id] = choice;
      else result.ignoredResolutions.push({ id, choice, reason: c?.governedBy ? `decided by ${c.governedBy}` : "no longer a conflict" });
    }
    if (result.conflicts.some(c => c.required && !result.resolutions[c.id])) issue("E21", "/conflicts", `Choose Use file or Keep ${PRODUCT_NAME} for every required conflict, then update preview.`);
  }
  return { origins, conflict, governed, unit, normalize };
}
export type MergeContext = ReturnType<typeof mergeContext>;

export function removedSubtrees(base: Map<string, Flat<ScopeData>>, local: Map<string, Flat<ScopeData>>, file: Map<string, Flat<ScopeData>>, identity: RefreshIdentity, ctx: MergeContext) {
  const removed = new Set([...base.keys()].filter(ref => local.has(ref) && !file.has(ref)));
  const members = new Set(removed);
  const children = new Map<string, string[]>();
  for (const [ref, row] of local) if (row.parent) children.set(row.parent, [...children.get(row.parent) ?? [], ref]);
  const pending = [...removed];
  while (pending.length) for (const ref of children.get(pending.pop()!) ?? []) if (!base.has(ref) && !file.has(ref) && !members.has(ref)) { members.add(ref); pending.push(ref); }
  const baseEstimates = new Map(identity.baseEstimates.filter(e => e.lifecycleState === "ACTIVE").map(e => [e.scopeRef, e.id]));
  const localEstimates = new Map(identity.localEstimates.filter(e => e.lifecycleState === "ACTIVE").map(e => [e.scopeRef, e.id]));
  const movedInto = new Set([...file.keys()].filter(ref => local.get(ref)?.parent !== base.get(ref)?.parent).map(ref => local.get(ref)?.parent));
  const result: { root: string; members: string[]; additions: string[]; conflictId?: string }[] = [];
  for (const ref of members) {
    if (members.has(local.get(ref)!.parent ?? "")) continue;
    const rows: string[] = [], stack = [ref];
    while (stack.length) { const id = stack.pop()!; rows.push(id); stack.push(...(children.get(id) ?? []).filter(c => members.has(c))); }
    const set = new Set(rows), additions = rows.filter(id => !base.has(id));
    const changed = additions.length || rows.some(id => !equal(scopeSemantic(local.get(id)!), scopeSemantic(base.get(id)!))
      || !estimateEqual(local.get(id)!.data.estimate, base.get(id)!.data.estimate) || baseEstimates.get(id) !== localEstimates.get(id))
      || rows.some(id => movedInto.has(id));
    const conflictId = changed ? `C:scope:${ref}:existence` : undefined;
    if (conflictId) {
      const row = local.get(ref)!;
      ctx.conflict({ id: conflictId, subject: { kind: "scope", ref, title: row.data.title, path: row.path }, unit: "existence", base: true, local: true, file: false, affectedItems: rows, localAdditions: additions });
      for (const id of rows) ctx.governed.set(`C:children:${id}`, conflictId);
      for (const id of file.keys()) if (set.has(local.get(id)?.parent ?? "")) ctx.governed.set(`C:scope:${id}:parent`, conflictId);
    }
    result.push({ root: ref, members: rows, additions, conflictId });
  }
  return result;
}

export function mergeScopeRow(b: Flat<ScopeData> | undefined, l: Flat<ScopeData>, f: Flat<ScopeData>, ctx: MergeContext, identity: RefreshIdentity, issue: ReturnType<typeof transferIssueCollector>): CandidateScope {
  const bu = b ? scopeUnits(b) : {}, lu = scopeUnits(l), fu = scopeUnits(f);
  const values: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(bu), ...Object.keys(lu), ...Object.keys(fu)])) {
    if (key === "actualEffortHours" && f.data.type === "WORK_PACKAGE" && f.data.actualEffortHours === undefined) { values[key] = lu[key] ?? null; continue; }
    if ((key === "completionPercent" || key === "contractType") && f.data.type === "WORK_PACKAGE" && f.data[key] === undefined) { values[key] = lu[key] ?? null; continue; }
    if (key === "nodeType") {
      if (f.data.type !== b?.data.type && f.data.type !== l.data.type) issue("E19", f.path, `Refresh cannot change a node type that ${PRODUCT_NAME} did not also change.`, `scope:${f.data.ref}`);
      values[key] = l.data.type; continue;
    }
    const empty = key.startsWith("dimension:") ? [] : null;
    values[key] = ctx.unit("scope", f.data.ref, f.data.title, f.path, key, bu[key] ?? empty, lu[key] ?? empty, fu[key] ?? empty, !!b);
  }
  if (l.data.type === "GROUP" && values.contractType != null) issue("E19", f.path, `Refresh cannot set a contract type on an item that is a group in ${PRODUCT_NAME}.`, `scope:${f.data.ref}`);
  if (l.data.type === "GROUP" && values.completionPercent != null) issue("E19", f.path, `Refresh cannot record completion on an item that is a group in ${PRODUCT_NAME}.`, `scope:${f.data.ref}`);
  if (l.data.type === "GROUP" && values.actualEffortHours != null) issue("E19", f.path, `Refresh cannot record actual effort on an item that is a group in ${PRODUCT_NAME}.`, `scope:${f.data.ref}`);
  const baseTags = new Map((b?.data.tags ?? []).map(t => [tagKey(t), t])), localTags = new Map((l.data.tags ?? []).map(t => [tagKey(t), t])), fileTags = new Map((f.data.tags ?? []).map(t => [tagKey(t), t]));
  const tags = [...new Set([...baseTags.keys(), ...localTags.keys(), ...fileTags.keys()])].filter(k => baseTags.has(k) === fileTags.has(k) ? localTags.has(k) : fileTags.has(k)).sort().map(k => localTags.get(k) ?? fileTags.get(k)!);
  for (const key of new Set([...baseTags.keys(), ...localTags.keys(), ...fileTags.keys()])) ctx.unit("scope", f.data.ref, f.data.title, f.path, `tag:${key}`, baseTags.has(key), localTags.has(key), fileTags.has(key), true);
  const localEstimate = identity.localEstimates.find(e => e.scopeRef === f.data.ref && e.lifecycleState === "ACTIVE"), baseEstimate = identity.baseEstimates.find(e => e.scopeRef === f.data.ref && e.lifecycleState === "ACTIVE");
  const estimate = ctx.unit("scope", f.data.ref, f.data.title, f.path, "estimate", b?.data.estimate, l.data.estimate, f.data.estimate, !!b,
    (a, side) => estimateEqual(a as ScopeData["estimate"], side as ScopeData["estimate"]), localEstimate?.id !== baseEstimate?.id) as ScopeData["estimate"];
  const data = { ref: f.data.ref, type: l.data.type, title: values.title as string, outlineCode: values.outlineCode as string | null,
    description: values.description as string | null, discipline: values.discipline as string | null, statusCode: values.statusCode as string | null,
    ...(l.data.type === "WORK_PACKAGE" ? {
      actualEffortHours: values.actualEffortHours as string | null,
      completionPercent: values.completionPercent as string | null,
      contractType: (values.contractType ?? (l.data.contractType === undefined ? undefined : null)) as ContractType | null | undefined,
    } : {}),
    tags, dimensionValues: Object.entries(values).filter(([k]) => k.startsWith("dimension:")).flatMap(([k, v]) => (v as string[]).map(value => ({ dimension: k.slice(10), value }))),
    resources: Object.entries(values).filter(([k, v]) => k.startsWith("resource:") && v !== null).map(([, v]) => v) as ScopeData["resources"], ...(estimate ? { estimate } : {}) } as ScopeData;
  // Resource order is provenance, not a merge unit. Preserve the defining side's order.
  const resourceOrder = [...f.data.resources ?? [], ...l.data.resources ?? []].map(r => `${r.resourceType}|${r.phase ?? "-"}`);
  data.resources?.sort((a, b) => resourceOrder.indexOf(`${a.resourceType}|${a.phase ?? "-"}`) - resourceOrder.indexOf(`${b.resourceType}|${b.phase ?? "-"}`));
  if (![...Object.keys(values)].some(k => k.startsWith("resource:") && ctx.origins.has(`scope:${f.data.ref}:${k}`))) data.resources = l.data.resources;
  return { data, parent: values.parent as string | null, sortOrder: l.sortOrder, path: f.path, lifecycleState: "ACTIVE" };
}

export function candidateRetired(identity: RefreshIdentity): CandidateScope[] {
  return identity.scope.filter(s => s.lifecycleState === "RETIRED").map(s => ({ data: { ref: s.ref, type: s.nodeType, title: s.title }, parent: s.parent, sortOrder: s.sortOrder, path: `/retired/${s.ref}`, lifecycleState: "RETIRED" }));
}
