import { escapeRegExpSource, PRODUCT_NAME } from "@/shared/product-name";
import type { RefreshChange, RefreshConflict, RefreshNames, RefreshPreview } from "@/domain/project-refresh/types";
import { commercialModeLabel, fieldLabel, metricTotalLabel, ownLabel, plainFieldValue, plainLabel, plainMessage } from "@/shared/plain-language";
import { importErrorLabel } from "./import-presentation";
import { phaseDurationLabel } from "@/features/editing/phase-duration";
import { calculatorInputLabels } from "@/shared/calculator-input-labels";

const labels: Record<string, string> = {
  RETIRED: "Retired", RESORTED: "Re-sorted", MODIFIED: "Modified", TAGS: "Tags", DIMENSIONS: "Dimensions", RESOURCES: "Resources",
  ESTIMATE_ADDED: "Estimate added", RE_ESTIMATED: "Re-estimated", RECALCULATED: "Recalculated",
};
const units: Record<string, string> = {
  contractType: "Contract type", title: "Title", outlineCode: "Outline code", description: "Description", discipline: "Department/Expertise", statusCode: "Status", actualEffortHours: "Actual effort (h)", completionPercent: "Completion (%)",
  parent: "Parent", children: "Order of children", estimate: "Estimate", existence: "Keep or retire this branch", tags: "Tags",
  dates: "Dates", phaseCode: "Phase code", external: "External id", workingDurationMinutes: "Working duration", calendarName: "Calendar",
  endsWithMilestone: "Ends with milestone", milestoneLabel: "Milestone label",
  notes: "Notes", name: "Name", nodeType: "Item kind", sortOrder: "Order key",
  assumptions: "Assumptions", openQuestions: "Open questions", sources: "Sources",
};
const object = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const list = (values: string[]) => values.length ? values.join(", ") : "—";
/** Totals are recalculated only when the estimate itself is written. */
export const refreshAfterTotalsNote = (labels: readonly string[]) => labels.some(l => l === "ESTIMATE_ADDED" || l === "RE_ESTIMATED" || l === "RECALCULATED") ? "recalculated result" : "stored, unchanged";
export const refreshChangeLabel = (label: string) => ownLabel(labels, label) ?? plainLabel(label);
export const refreshUnitLabel = (unit: string) => ownLabel(units, unit) ?? fieldLabel(unit);
export const refreshNumber = (value: unknown) => typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value) ? value.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "") : String(value);
const emptyNames: RefreshNames = { items: {}, paths: {}, codes: {}, kinds: {}, locations: {}, resourceTypes: {}, dimensions: {}, dimensionValues: {} };
type Kind = "scope" | "phase";
type ValueOptions = { kind?: Kind; source?: "stored" | "file" | "result" };
type Issue = RefreshPreview["warnings"][number];

/** Kind-qualified references stay internal; every rendered entity has one unique path label. */
export function refreshPresentation(preview: Pick<RefreshPreview, "names" | "conflicts" | "resolutions" | "warnings" | "calculationDifferences"> & { errors?: Issue[] }) {
  const names = preview.names ?? emptyNames, conflicts = new Map(preview.conflicts.map(row => [row.id, row]));
  const keys = Object.keys(names.items).sort(), counts = new Map<string, number>();
  for (const key of keys) { const path = names.paths[key] ?? names.items[key]!; counts.set(path, (counts.get(path) ?? 0) + 1); }
  const candidates = keys.map(key => {
    const path = names.paths[key] ?? names.items[key]!, code = names.codes[key];
    return { key, label: (counts.get(path) ?? 0) > 1 && code ? `${path} (${key.startsWith("scope:") ? "outline" : "phase code"} ${code})` : path };
  });
  counts.clear(); for (const row of candidates) counts.set(row.label, (counts.get(row.label) ?? 0) + 1);
  const ordinals = new Map<string, number>(), unique = new Map<string, string>(), used = new Set<string>();
  for (const row of candidates) {
    const total = counts.get(row.label)!, n = (ordinals.get(row.label) ?? 0) + 1; ordinals.set(row.label, n);
    let label = total > 1 ? `${row.label} (${n} of ${total})` : row.label;
    while (used.has(label)) label += " (distinct item)";
    used.add(label); unique.set(row.key, label);
  }
  const name = (ref: string, kind: Kind = "scope") => unique.get(`${kind}:${ref}`) ?? unique.get(`${kind}:${kind === "scope" ? "s" : "p"}-${ref.toLowerCase()}`)
    ?? (ref === "scope-root" ? "Project root" : ref === "phase-root" ? "Project phases" : kind === "phase" ? "Unknown phase" : "Unknown item");
  const subject = (ref: string, fallback?: string, key?: string, kind: Kind = "scope") => key === "children" && (ref === "scope-root" || ref === "phase-root")
    ? ref === "scope-root" ? "Project root" : "Project phases" : unique.get(`${kind}:${ref}`) ?? fallback ?? name(ref, kind);
  const entitySubject = (ref: string, kind: Kind) => {
    const type = ownLabel(names.kinds, `scope:${ref}`);
    return `${kind === "phase" ? "Phase" : type === "GROUP" ? "Branch" : type === "WORK_PACKAGE" ? "Work package" : "Item"} ${name(ref, kind)}`;
  };
  const recalculationLabel = (ref: string) => `${entitySubject(ref, "scope")} · Recalculated estimate`;
  const conflictKind = (row: RefreshConflict): Kind => row.subject.kind === "phase" || row.subject.kind === "children" && (row.subject.path.startsWith("/phase") || row.subject.ref === "phase-root") ? "phase" : "scope";
  const tag = (input: unknown): string => {
    if (typeof input === "string") { try { return tag(JSON.parse(input)); } catch { return input; } }
    if (Array.isArray(input)) return input.join(": ");
    const row = object(input); return row ? [row.category, row.name].filter(Boolean).join(": ") : "—";
  };
  const unit = (key: string, kind?: RefreshChange["kind"]) => {
    if (key === "existence" && kind && kind !== "scope") return "Name";
    if (key.startsWith("dimension:")) return `Dimension ${ownLabel(names.dimensions, key.slice(10)) ?? key.slice(10)}`;
    if (key.startsWith("resource:")) {
      const separator = key.lastIndexOf("|"), type = key.slice(9, separator), phase = key.slice(separator + 1);
      return `Resource ${ownLabel(names.resourceTypes, type) ?? type} (${phase && phase !== "-" ? `phase ${name(phase, "phase")}` : "no phase"})`;
    }
    if (key.startsWith("tag:")) return `Tag ${tag(key.slice(4))}`;
    return refreshUnitLabel(key);
  };
  const totals = (input: unknown) => {
    const row = object(input);
    return row ? list(Object.entries(row).map(([key, amount]) => `${metricTotalLabel(key).replace(/ · h$/, "")}: ${refreshNumber(amount)} h`)) : "—";
  };
  function inputs(input: Record<string, unknown>, model: string): string {
    return list(Object.entries(input).map(([key, amount]) => {
      if (key === "selectedEffortOverride") {
        const row = object(amount);
        return row ? `Manual adjustment: ${refreshNumber(row.hours)} h; reason: ${row.reason ?? "—"}; source formula: ${row.sourceFormula ?? "—"}` : "Manual adjustment: —";
      }
      const label = ownLabel(calculatorInputLabels, key) ?? fieldLabel(key), suffix = label.endsWith(" · h") ? " h" : label.endsWith(" · %") ? " %" : "";
      const text = amount == null ? "—" : key === "commercialMode" ? commercialModeLabel(String(amount), model) : plainFieldValue(key, typeof amount === "string" && !["workPackageType", "sourceFormula", "reason"].includes(key) ? refreshNumber(amount) : String(amount), model);
      return `${label.replace(/ · [h%]$/, "")}: ${text}${amount == null || key === "commercialBufferRate" || key === "shareRatio" ? "" : suffix}`;
    }));
  }
  function estimate(row: Record<string, unknown>, source: ValueOptions["source"]): string {
    const model = String(row.model), allocation = object(row.phaseAllocation), allocations = Array.isArray(allocation?.rows) ? allocation.rows : [];
    return [`Model: ${row.model == null ? "—" : plainLabel(model)}`, `Calculator version: ${row.calculatorVersion ?? "not supplied"}`,
      `Inputs: ${inputs(object(row.inputs) ?? {}, model)}`,
      `Totals (${source === "file" ? "from file; will be recalculated on save" : source === "result" ? "recalculated result" : "stored"}): ${row.calculated == null ? "Not supplied" : totals(row.calculated)}`,
      ...allocations.map(input => { const entry = object(input); return entry ? `${name(String(entry.phase), "phase")}: ${refreshNumber(entry.value)} ${allocation?.mode === "PERCENT" ? "%" : "h"}` : "—"; })].join(" · ");
  }
  function value(key: string, input: unknown, options: ValueOptions = {}): string {
    const kind = options.kind ?? "scope";
    if (input == null) return "—";
    if (key === "parent") return name(String(input), kind);
    if (key === "children" && Array.isArray(input)) return list(input.map(ref => name(String(ref), kind)));
    if (key.startsWith("dimension:") && Array.isArray(input)) return list(input.map(v => ownLabel(names.dimensionValues, JSON.stringify([key.slice(10), v])) ?? String(v)));
    if (key === "tags" && Array.isArray(input)) return list(input.map(tag));
    if (key === "dates" && Array.isArray(input)) return `Start: ${input[0] ?? "—"} · Finish: ${input[1] ?? "—"}`;
    if (key === "external" && Array.isArray(input)) return list(input.filter(v => v != null).map(String));
    if (key === "existence" && typeof input === "boolean") return input ? "Keep this branch" : "Retire this branch";
    if (typeof input === "boolean") return input ? "Yes" : "No";
    if (Array.isArray(input)) return list(input.map(v => value(key, v, options)));
    const row = object(input);
    if (row) {
      if (key === "estimate") return estimate(row, options.source);
      if (key.startsWith("resource:")) return [row.percent == null ? "Demand not specified" : `${refreshNumber(row.percent)} %`, row.phase == null ? "No phase" : `Phase: ${name(String(row.phase), "phase")}`].join(" · ");
      if (key === "existence") return String(row.title ?? row.name ?? row.label ?? "Added");
      return list(Object.entries(row).filter(([k]) => k !== "ref" && k !== "calculatorVersion").map(([k, v]) => `${refreshUnitLabel(k)}: ${value(k, v, options)}`));
    }
    if (key === "workingDurationMinutes" && typeof input === "string" && /^\d+(?:\.\d+)?$/.test(input)) return phaseDurationLabel(input);
    return plainFieldValue(key, String(input));
  }
  const conflictSubject = (row: RefreshConflict) => subject(row.subject.ref, row.subject.kind === "children" ? undefined : row.subject.title, row.unit, conflictKind(row));
  const governed = (id: string) => `Decided by your choice for ${conflicts.has(id) ? conflictSubject(conflicts.get(id)!) : "this branch"}: keep or retire this branch`;
  const conflictTitle = (row: RefreshConflict) => `${conflictSubject(row)} · ${unit(row.unit)}`;
  const origin = (id: string) => id === "FILE" ? "From the file" : `Your choice: ${preview.resolutions[id] === "LOCAL" ? `keep ${PRODUCT_NAME}` : "use file"}${conflicts.has(id) ? ` · ${conflictSubject(conflicts.get(id)!)}` : ""}`;
  const ignored = (row: RefreshPreview["ignoredResolutions"][number]) => {
    const conflict = conflicts.get(row.id), match = /^C:(scope|phase|children):([^:]+)/.exec(row.id);
    const kind = match?.[1] === "phase" || match?.[2]?.startsWith("p-") || match?.[2] === "phase-root" ? "phase" : "scope";
    const title = conflict ? conflictSubject(conflict) : match ? subject(match[2]!, undefined, match[1] === "children" ? "children" : undefined, kind) : "Previous choice";
    return `${title}: ${row.reason.startsWith("decided by ") ? governed(row.reason.slice(11)) : "No longer needed because this field has no conflict."}`;
  };
  function issueSubject(row: Issue): string {
    const match = /^[EW]\d+:(scope|phases?):(.+)$/.exec(row.id);
    if (match) return entitySubject(match[2]!, match[1] === "scope" ? "scope" : "phase");
    let path = row.path;
    while (path) {
      const location = ownLabel(names.locations, path);
      if (location) {
        if (Object.hasOwn(names.items, location)) return entitySubject(location.slice(location.indexOf(":") + 1), location.startsWith("phase:") ? "phase" : "scope");
        return location;
      }
      path = path.slice(0, path.lastIndexOf("/"));
    }
    return row.path.startsWith("/source") ? "Export source" : row.path === "/summary" ? "Retirement summary" : row.path.startsWith("/phase") ? "Project phases" : row.path === "/candidate" ? "Project hierarchy" : row.path === "/conflicts" ? "Conflict choices" : "Project";
  }
  /** Protect inserted user labels while translating only diagnostic tokens. */
  function diagnostic(row: Issue): string {
    const inserted: string[] = [], put = (label: string) => `⟦${inserted.push(label) - 1}⟧`;
    let message = importErrorLabel(row);
    // Quoted values come from the file and must be shown exactly as typed.
    message = message.replace(/"[^"]*"/g, quoted => put(quoted));
    message = message.replace(/Unknown phase ref ([^.]+)\./g, (_, ref: string) => unique.has(`phase:${ref}`) ? `Phase ${put(name(ref, "phase"))} is not listed in the file.` : "A phase allocation points to a phase that is not in this project.");
    message = message.replace(/Uses parent phase ([^.]+)\./g, (_, ref: string) => `Uses parent phase ${put(name(ref, "phase"))}.`);
    message = message.replace(new RegExp(`${escapeRegExpSource(PRODUCT_NAME)} moves to review or undo: ([^.]+)\\.`, "g"), (_, refs: string) => `${PRODUCT_NAME} moves to review or undo: ${refs.split(", ").map(ref => put(name(ref, "scope"))).join(", ")}.`);
    message = message.replace(/(Scope hierarchy cycle detected at |Phase cycle detected at |Duplicate scope item |Parent phase |Parent |WORK_PACKAGE |Active item |retired item )([a-z0-9-]+)/g,
      (_, prefix: string, ref: string) => prefix + put(name(ref, prefix.toLowerCase().includes("phase") ? "phase" : "scope")));
    message = message.replace(/(?:[sp]-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, token => {
      const kind: Kind = token.startsWith("p-") || /phase/i.test(row.message) && !token.startsWith("s-") ? "phase" : "scope";
      const ref = /^[sp]-/.test(token) ? token : `${kind === "scope" ? "s" : "p"}-${token}`;
      return put(name(ref, kind));
    });
    message = message.replace(/\b[A-Z][A-Z0-9_]*\b/g, token => token === "FIXED" || token === "EFFORT_DRIVEN" ? commercialModeLabel(token) : plainLabel(token));
    return plainMessage(message).replace(/⟦(\d+)⟧/g, (_, index: string) => inserted[Number(index)]!);
  }
  const issueText = (row: Issue) => `${row.rule === "W3" && /^W3:scope:/.test(row.id) ? recalculationLabel(row.id.slice(9)) : issueSubject(row)}: ${diagnostic(row)}`;
  function issueLabels(rows: Issue[]) {
    const texts = rows.map(issueText), totals = new Map<string, number>(), positions = new Map<string, number>();
    for (const text of texts) totals.set(text, (totals.get(text) ?? 0) + 1);
    return new Map(rows.map((row, index) => { const text = texts[index]!, count = totals.get(text)!, n = (positions.get(text) ?? 0) + 1; positions.set(text, n); return [row.id, count > 1 ? `${text} (${n} of ${count})` : text]; }));
  }
  const warnings = issueLabels(preview.warnings), errors = issueLabels(preview.errors ?? []);
  return { name, subject, unit, value, totals, conflictKind, conflictTitle, governed, origin, ignored, recalculationLabel,
    changeTitle: (row: RefreshChange) => row.kind === "scope" || row.kind === "phase" ? name(row.ref, row.kind) : row.title,
    command: (code: string) => fieldLabel(code.toLowerCase()),
    warning: (row: Issue) => warnings.get(row.id) ?? issueText(row), error: (row: Issue) => errors.get(row.id) ?? issueText(row),
  };
}
