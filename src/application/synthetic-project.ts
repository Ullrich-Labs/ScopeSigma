import type { Actor } from "@/application/project-command-schemas";
import type { ScopeSigmaDatabase } from "@/db/client";
import type { TransferEstimate, TransferGroup, TransferScopeItem, TransferWorkPackage } from "@/contracts/project-transfer";
import { createSyntheticDataset, SYNTHETIC_PHASES, type SyntheticDataset } from "@/domain/fixtures/synthetic-project";
import { ProjectExportService } from "./project-export-service";
import { ProjectRefreshService } from "./project-refresh-service";
import { HierarchyQueries } from "./hierarchy-queries";
import { BOOTSTRAP_SEQUENCE } from "./project-write-protocol";

/** Populate an empty synthetic project through the existing atomic refresh service.
 * Refresh owns validation, the project lock, revisions, actor, Change Set and receipt.
 * This helper creates no workbook metadata or import provenance.
 */
export async function seedSyntheticProject(database: ScopeSigmaDatabase, input: {
  projectId: string;
  requestId: string;
  actor: Actor;
  dataset?: SyntheticDataset;
}) {
  const document = (await new ProjectExportService(database).export(input.projectId)).document;
  const scope = document.scope;
  const existing = scope && !scope.children?.length
    ? (await new HierarchyQueries(database).atSequence(input.projectId, document.source?.changeSequence)).items[0]
    : undefined;
  const bootstrapRoot = existing?.projectSequence === BOOTSTRAP_SEQUENCE && existing.revisionNumber === 1 ? scope : undefined;
  if ((scope && !bootstrapRoot) || document.phases?.length || document.tags?.length || document.dimensions?.length) {
    throw new Error("Synthetic seeding requires an empty project.");
  }
  const dataset = input.dataset ?? createSyntheticDataset();
  const dimensionFields = [
    ["systemSplitType", "system_split_type", "System split type"],
    ["machine", "machine", "Machine"],
  ] as const;
  // D-208: work packages name the starter "Software" entry; add it when the project lacks it.
  if (document.departments && !document.departments.some(row => row.name === "Software")) document.departments = [...document.departments, { name: "Software" }];
  document.phases = SYNTHETIC_PHASES.map(phase => ({ ...phase, ref: phase.phaseCode.toLowerCase() }));
  document.tags = [...new Map(dataset.rows.flatMap(row => row.tags).map(tag => [JSON.stringify(tag), tag])).values()];
  document.dimensions = dimensionFields.map(([field, key, name]) => ({
    key, name, isMultiValue: false,
    values: [...new Set(dataset.rows.flatMap(row => row.dimensions[field] ? [row.dimensions[field]!] : []))]
      .sort().map(value => ({ key: value, label: value })),
  }));
  const nodes: TransferScopeItem[] = dataset.rows.map((row, index) => {
    const common = {
      ref: `synthetic-${index}`, title: row.title, description: row.description,
      outlineCode: row.outlineCode, discipline: row.nodeType === "GROUP" ? null : "Software", tags: row.tags,
      dimensionValues: dimensionFields.flatMap(([field, dimension]) =>
        row.dimensions[field] ? [{ dimension, value: row.dimensions[field]! }] : []),
    };
    if (row.nodeType === "GROUP") return { ...common, type: "GROUP", children: [] } satisfies TransferGroup;
    if (!row.calculator) return { ...common, type: "WORK_PACKAGE" };
    return {
      ...common, type: "WORK_PACKAGE",
      estimate: {
        model: row.calculator.calculatorFamily,
        calculatorVersion: row.calculator.calculatorVersion,
        inputs: row.calculator.inputs as TransferEstimate["inputs"],
        phaseAllocation: {
          mode: "HOURS",
          rows: row.allocations.map(allocation => ({ phase: allocation.phaseCode.toLowerCase(), value: allocation.resolvedHours })),
        },
      },
    } as TransferWorkPackage;
  });
  const root: TransferGroup = { ref: bootstrapRoot?.ref ?? "synthetic-root", type: "GROUP", title: "Imported scope", children: [] };
  for (const [index, row] of dataset.rows.entries()) {
    const parent = row.parentIndex === null ? root : nodes[row.parentIndex];
    if (!parent || parent.type !== "GROUP") throw new Error("Invalid synthetic parent.");
    (parent.children ??= []).push(nodes[index]!);
  }
  document.scope = root;
  const content = JSON.stringify(document);
  const service = new ProjectRefreshService(database);
  const preview = await service.preview(input.projectId, { content });
  if (preview.errors.length) throw new Error(`Synthetic fixture refused: ${JSON.stringify(preview.errors)}`);
  const result = await service.commit({
    projectId: input.projectId, requestId: input.requestId, actor: input.actor, content,
    sha256: preview.sha256, fingerprint: preview.fingerprint, observedSequence: preview.observedSequence,
    resolutions: preview.resolutions, acknowledgedWarningIds: preview.warnings.map(warning => warning.id),
    changeSet: { reasonCode: "OTHER", internalReason: "Create invented synthetic calculation fixture" },
  });
  return { ...result, entityId: result.changeSetId };
}
