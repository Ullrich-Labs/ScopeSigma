import type { ProjectTransferDocument } from "@/contracts/project-transfer";
import type { RefreshNames } from "@/domain/project-refresh/types";

const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const rows = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value.map(record) : [];
const text = (value: unknown, fallback = "") => typeof value === "string" ? value : fallback;

/** Current labels win; file locations identify diagnostics, even when validation blocked its plan. */
export function refreshPresentationNames(base: ProjectTransferDocument, local: ProjectTransferDocument, file?: unknown): RefreshNames {
  const dictionary = (): Record<string, string> => Object.create(null);
  const names: RefreshNames = { items: dictionary(), paths: dictionary(), codes: dictionary(), kinds: dictionary(), locations: dictionary(), resourceTypes: dictionary(), dimensions: dictionary(), dimensionValues: dictionary() };
  const locations: Record<string, string>[] = [];
  for (const source of [base, file, local]) {
    const doc = record(source), at = dictionary(); locations.push(at);
    const stack = [
      ...(doc.scope ? [{ node: record(doc.scope), kind: "scope", path: [] as string[], location: "/scope" }] : []),
      ...rows(doc.phases).map((node, i) => ({ node, kind: "phase", path: [] as string[], location: `/phases/${i}` })),
    ];
    let visited = 0;
    while (stack.length && visited++ < 12000) {
      const { node, kind, path, location } = stack.pop()!, ref = text(node.ref);
      const title = text(kind === "scope" ? node.title : node.name, "Unnamed item"), branch = [...path, title], key = `${kind}:${ref}`;
      if (ref) {
        names.items[key] = title; names.paths[key] = branch.join(" › ");
        names.codes[key] = text(kind === "scope" ? node.outlineCode : node.phaseCode);
        names.kinds[key] = kind === "phase" ? "PHASE" : text(node.type, "SCOPE"); at[location] = key;
      }
      if (branch.length < 64) rows(node.children).forEach((child, i) => stack.push({ node: child, kind, path: branch, location: `${location}/children/${i}` }));
    }
    rows(doc.resourceTypes).forEach((row, i) => { const name = text(row.name, "Unnamed resource type"); names.resourceTypes[text(row.key)] = name; at[`/resourceTypes/${i}`] = `Resource type ${name}`; });
    rows(doc.tags).forEach((row, i) => { at[`/tags/${i}`] = `Tag ${text(row.category)}: ${text(row.name)}`; });
    rows(doc.dimensions).forEach((row, i) => {
      const key = text(row.key), name = text(row.name, "Unnamed dimension"); names.dimensions[key] = name; at[`/dimensions/${i}`] = `Dimension ${name}`;
      rows(row.values).forEach((value, j) => { const label = text(value.label, "Unnamed value"); names.dimensionValues[JSON.stringify([key, text(value.key)])] = label; at[`/dimensions/${i}/values/${j}`] = `Dimension ${name} › ${label}`; });
    });
  }
  Object.assign(names.locations, locations[0], locations[2], locations[1]);
  return names;
}
