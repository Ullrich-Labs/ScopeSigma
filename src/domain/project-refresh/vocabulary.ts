import { PRODUCT_NAME } from "@/shared/product-name";
import type { ProjectTransferDocument } from "@/contracts/project-transfer";
import { normalizeControlledName } from "@/domain/project-vocabulary";
import type { transferIssueCollector } from "@/domain/project-transfer/issues";
import type { CandidateScope, Flat, RefreshChange, RefreshWritePlan, ScopeData } from "./types";
import { equal, tagKey } from "./units";
import { transferDepartmentName, transferDepartments } from "@/domain/project-transfer/departments";

const setupGuidance = "Retire or rename choices in Project setup, then export again.";

export function mergeVocabulary(file: ProjectTransferDocument, local: ProjectTransferDocument, issue: ReturnType<typeof transferIssueCollector>, changes: RefreshChange[]) {
  const added: RefreshWritePlan["vocabulary"] = { resourceTypes: [], departments: [], tags: [], dimensions: [] };
  const merged = { resourceTypes: [...local.resourceTypes ?? []], departments: [...local.departments ?? transferDepartments(local).map(({ name }) => ({ name }))] as NonNullable<ProjectTransferDocument["departments"]>, tags: [...local.tags ?? []], dimensions: (local.dimensions ?? []).map(d => ({ ...d, values: [...d.values] })) };
  function add(kind: RefreshChange["kind"], ref: string, title: string, target: unknown) { changes.push({ kind, ref, title, labels: ["ADDED"], before: null, after: target, units: [{ unit: "existence", before: null, after: target, origin: "FILE" }] }); }
  function label(path: string, same: boolean) { if (!same) issue("W10", path, "The existing project vocabulary label is kept."); }
  function retirement(path: string, title: string, entry: { retired?: true }, old?: { retired?: true }) {
    if (entry.retired === old?.retired) return true;
    issue("E19", path, old?.retired
      ? `${title} is retired in ${PRODUCT_NAME} and must stay marked as retired in the file. ${setupGuidance}`
      : `${title} cannot be retired through refresh. ${setupGuidance}`);
    return false;
  }
  function collision(path: string, a: string[], rows: string[][]) {
    if (rows.some(row => row.some((v, i) => normalizeControlledName(v) === normalizeControlledName(a[i]!)))) issue("W1", path, "A new vocabulary key or label collides with the project after normalisation.");
  }
  for (const [i, r] of (file.resourceTypes ?? []).entries()) {
    const old = merged.resourceTypes.find(o => o.key === r.key), path = `/resourceTypes/${i}`;
    if (!retirement(path, `Resource type "${r.name}"`, r, old)) continue;
    if (old) label(path, old.name === r.name);
    else { collision(path, [r.key, r.name], merged.resourceTypes.map(o => [o.key, o.name])); added.resourceTypes!.push(r); merged.resourceTypes.push(r); add("resourceType", r.key, r.name, r); }
  }
  // D-208: a 1.6 file lists its departments. An older file names them only through work-package
  // disciplines; addImplicitDepartments adds the ones the refreshed scope actually uses.
  for (const [i, d] of (file.departments ?? []).entries()) {
    const old = merged.departments.find(o => o.name.trim() === d.name.trim()), path = `/departments/${i}`;
    if (!retirement(path, `Department/Expertise "${d.name}"`, d, old)) continue;
    if (!old) { collision(path, [d.name], merged.departments.map(o => [o.name])); added.departments!.push(d); merged.departments.push(d); add("department", d.name, d.name, d); }
  }
  for (const [i, t] of (file.tags ?? []).entries()) {
    const old = merged.tags.find(o => tagKey(o) === tagKey(t)), path = `/tags/${i}`;
    if (!retirement(path, `Tag "${t.category}: ${t.name}"`, t, old)) continue;
    if (old) label(path, equal(old, t));
    else { collision(path, [JSON.stringify([normalizeControlledName(t.category), normalizeControlledName(t.name)])], merged.tags.map(o => [JSON.stringify([normalizeControlledName(o.category), normalizeControlledName(o.name)])])); added.tags!.push(t); merged.tags.push(t); add("tag", tagKey(t), t.name, t); }
  }
  for (const [i, d] of (file.dimensions ?? []).entries()) {
    let old = merged.dimensions.find(o => o.key === d.key);
    const path = `/dimensions/${i}`, isNew = !old;
    if (!old) {
      collision(path, [d.key, d.name], merged.dimensions.map(o => [o.key, o.name]));
      old = { ...d, values: [] }; merged.dimensions.push(old); add("dimension", d.key, d.name, d);
    } else label(path, old.name === d.name);
    if (d.isMultiValue !== old.isMultiValue) issue("E19", path, "Refresh cannot change a dimension's isMultiValue setting.");
    const values: typeof d.values = [];
    for (const [j, v] of d.values.entries()) {
      const prior = old.values.find(o => o.key === v.key), vp = `${path}/values/${j}`;
      if (!retirement(vp, `Dimension value "${d.name}: ${v.label}"`, v, prior)) continue;
      if (prior) label(vp, prior.label === v.label);
      else { collision(vp, [v.key, v.label], old.values.map(o => [o.key, o.label])); old.values.push(v); values.push(v); add("dimensionValue", JSON.stringify([d.key, v.key]), v.label, v); }
    }
    if (isNew || values.length) added.dimensions!.push({ ...d, values });
  }
  if (file.project.name !== local.project.name) issue("W10", "/project/name", "The existing project name is kept.");
  return { added, merged };
}

/** D-208: departments of a pre-1.6 file are implicit; add the names the planned scope uses that the project lacks. */
export function addImplicitDepartments(file: ProjectTransferDocument, scope: ReadonlyMap<string, CandidateScope>, vocabulary: ReturnType<typeof mergeVocabulary>,
  issue: ReturnType<typeof transferIssueCollector>, changes: RefreshChange[]) {
  if (file.departments) return;
  for (const row of scope.values()) {
    if (row.lifecycleState === "RETIRED") continue;
    const name = transferDepartmentName(row.data);
    if (!name || vocabulary.merged.departments.some(o => o.name.trim() === name)) continue;
    if (vocabulary.merged.departments.some(o => normalizeControlledName(o.name) === normalizeControlledName(name))) issue("W1", "/scope", "A new vocabulary key or label collides with the project after normalisation.");
    const entry = { name };
    vocabulary.added.departments!.push(entry); vocabulary.merged.departments.push(entry);
    changes.push({ kind: "department", ref: name, title: name, labels: ["ADDED"], before: null, after: entry, units: [{ unit: "existence", before: null, after: entry, origin: "FILE" }] });
  }
}

/** Carry-over is judged against L, even if the export at S had the association. */
export function validateRetiredAssociations(scope: ReadonlyMap<string, CandidateScope>, local: ReadonlyMap<string, Flat<ScopeData>>,
  vocabulary: Pick<ProjectTransferDocument, "resourceTypes" | "departments" | "tags" | "dimensions">, issue: ReturnType<typeof transferIssueCollector>) {
  const tags = new Set(vocabulary.tags?.filter(t => t.retired).map(tagKey));
  const values = new Set(vocabulary.dimensions?.flatMap(d => d.values.filter(v => v.retired).map(v => JSON.stringify([d.key, v.key]))));
  const resources = new Map(vocabulary.resourceTypes?.filter(r => r.retired).map(r => [r.key, r.name]));
  const departments = new Set(vocabulary.departments?.filter(d => d.retired).map(d => d.name.trim()));
  if (!tags.size && !values.size && !resources.size && !departments.size) return;
  const valueLabels = new Map(vocabulary.dimensions?.flatMap(d => d.values.map(v => [JSON.stringify([d.key, v.key]), `${d.name}: ${v.label}`] as const)));
  for (const [ref, row] of scope) {
    if (row.lifecycleState !== "ACTIVE") continue;
    const prior = local.get(ref)?.data, subject = `scope:${ref}`;
    const priorTags = new Set(prior?.tags?.map(tagKey)), priorValues = new Set(prior?.dimensionValues?.map(v => JSON.stringify([v.dimension, v.value])));
    const priorResources = new Set(prior?.resources?.map(r => r.resourceType));
    const reject = (choice: string) => issue("E22", row.path, `Item "${row.data.title}" cannot add retired ${choice}; its current ${PRODUCT_NAME} revision does not have it. ${setupGuidance}`, subject);
    for (const tag of row.data.tags ?? []) if (tags.has(tagKey(tag)) && !priorTags.has(tagKey(tag))) reject(`tag "${tag.category}: ${tag.name}"`);
    for (const value of row.data.dimensionValues ?? []) {
      const key = JSON.stringify([value.dimension, value.value]);
      if (values.has(key) && !priorValues.has(key)) reject(`dimension value "${valueLabels.get(key)}"`);
    }
    // A carried resource type may change phase or percentage (ADR-059 decision 4).
    for (const resource of row.data.resources ?? []) if (resources.has(resource.resourceType) && !priorResources.has(resource.resourceType)) reject(`resource type "${resources.get(resource.resourceType)}"`);
    const department = transferDepartmentName(row.data);
    if (department && departments.has(department) && (prior ? transferDepartmentName(prior) : null) !== department) reject(`Department/Expertise "${department}"`);
  }
}
