import { calculateConfigured } from "@/domain/calculators/component-build-up-v1";
import { configuredArtifactDifferences } from "./configured-calculator-artifact";
import { isDeepStrictEqual } from "node:util";
import { eq } from "drizzle-orm";
import type { ScopeSigmaDatabase } from "@/db/client";
import * as t from "@/db/schema";
import { managedModelArtifactDifferences } from "./legacy-definitions";
import { calculateVersionedModel, isMaintained, managedLookups, managedModels, type ManagedModelKey } from "@/domain/calculators/registry";
import { compareStoredCalculation, parityDifference, type ParityDifference } from "@/domain/calculators/recalculation-parity";

interface Counts { checked: number; matches: number; mismatches: number }
interface Mismatch {
  projectId: string; estimateId: string; revisionId: string; revisionNumber: number;
  projectSequence: number; modelVersionId: string; family: string; version: string;
  reasons: string[]; differences: ParityDifference[];
}
export interface RecalculationParityReport {
  totals: Counts;
  models: (Counts & { modelVersionId: string; family: string; version: string; metadata: "CHECKED" | "NO_MAINTAINED_DEFINITION" })[];
  projects: (Counts & { projectId: string })[];
  // Model versions whose publication metadata has no maintained artifact to
  // compare against (e.g. 260722-v1). Their replay is checked; metadata is not.
  metadataUncheckedModelVersionIds: string[];
  mismatches: Mismatch[];
}
// Database-derived labels are reported only when they look like model keys or
// versions, so corrupted definition rows cannot carry free text into reports.
const reportLabel = (value: string) => /^[a-z0-9_.-]{1,64}$/i.test(value) ? value : "UNRECOGNISED";
const counts = (): Counts => ({ checked: 0, matches: 0, mismatches: 0 });
function groupBy<T>(rows: T[], key: (row: T) => string) {
  const groups = new Map<string, T[]>();
  for (const row of rows) { const id = key(row); const group = groups.get(id) ?? []; group.push(row); groups.set(id, group); }
  return groups;
}

// All reads (including definition provenance) use one consistent snapshot. No
// lifecycle/current-pointer predicate: superseded and retired evidence is checked.
export async function checkRecalculationParity(database: ScopeSigmaDatabase): Promise<RecalculationParityReport> {
  return database.transaction(async tx => {
    const revisions = await tx.select().from(t.estimateRevisions).orderBy(t.estimateRevisions.projectId, t.estimateRevisions.id);
    const components = groupBy(await tx.select().from(t.estimateComponents), r => r.estimateRevisionId);
    const links = groupBy(await tx.select().from(t.estimateRevisionLookupVersions), r => r.estimateRevisionId);
    const modelRows = await tx.select({ model: t.calculationModelVersions, family: t.calculationModelFamilies.key })
      .from(t.calculationModelVersions).innerJoin(t.calculationModelFamilies, eq(t.calculationModelFamilies.id, t.calculationModelVersions.familyId));
    const models = new Map(modelRows.map(r => [r.model.id, r]));
    const lookupRows = await tx.select({ lookup: t.lookupSetVersions, key: t.lookupSets.key }).from(t.lookupSetVersions)
      .innerJoin(t.lookupSets, eq(t.lookupSets.id, t.lookupSetVersions.lookupSetId));
    const lookups = new Map(lookupRows.map(r => [r.lookup.id, r]));
    const entries = groupBy(await tx.select({ versionId: t.lookupEntries.lookupSetVersionId, key: t.lookupEntries.key,
      inputJson: t.lookupEntries.inputJson, outputJson: t.lookupEntries.outputJson, sortOrder: t.lookupEntries.sortOrder }).from(t.lookupEntries), r => r.versionId);
    const projectRows = await tx.select({ projectId: t.projects.id }).from(t.projects).orderBy(t.projects.id);
    const report: RecalculationParityReport = { totals: counts(), models: [], projects: projectRows.map(r => ({ ...r, ...counts() })), metadataUncheckedModelVersionIds: [], mismatches: [] };
    const projectCounts = new Map(report.projects.map(r => [r.projectId, r]));
    const modelCounts = new Map<string, RecalculationParityReport["models"][number]>();
    for (const revision of revisions) {
      const found = models.get(revision.modelVersionId);
      const family = found?.family ?? "MISSING", version = found?.model.version ?? "MISSING";
      const definition = Object.hasOwn(managedModels, family) ? managedModels[family as ManagedModelKey] : undefined;
      const configured = found?.model.configuredDefinitionJson;
      const metadata = configured || definition?.version === version ? "CHECKED" : "NO_MAINTAINED_DEFINITION";
      let modelCount = modelCounts.get(revision.modelVersionId);
      if (!modelCount) {
        modelCount = { modelVersionId: revision.modelVersionId, family: reportLabel(family), version: reportLabel(version), metadata, ...counts() };
        modelCounts.set(revision.modelVersionId, modelCount); report.models.push(modelCount);
      }
      const differences: ParityDifference[] = [], reasons: string[] = [];
      if (!found) { reasons.push("MODEL_MISSING"); differences.push(parityDifference("model_version")); }
      else {
        if (found.model.status === "DRAFT") { reasons.push("DRAFT_MODEL_REFERENCE"); differences.push(parityDifference("model_version.status")); }
        if (metadata === "CHECKED") for (const path of configured ? configuredArtifactDifferences(family, found.model) : managedModelArtifactDifferences(family as ManagedModelKey, found.model)) differences.push(parityDifference(`model_version.${path}`));
      }
      try {
        const result = configured ? calculateConfigured(configured, revision.inputsJson, { familyKey: family, version }) : calculateVersionedModel(family, version, revision.inputsJson);
        differences.push(...compareStoredCalculation({ ...revision, components: components.get(revision.id) ?? [] }, result));
        const refs = (links.get(revision.id) ?? []).map(link => lookups.get(link.lookupSetVersionId));
        const executed = refs.map(r => r ? `${r.key}/${r.lookup.version}` : "MISSING").sort();
        if (!isDeepStrictEqual(executed, [...result.lookupVersions].sort())) differences.push(parityDifference("estimate_revision_lookup_versions"));
        // Validate every referenced table, including unexpected extra references.
        for (const ref of refs) {
          if (!ref) continue;
          const definition = Object.hasOwn(managedLookups, ref.key) ? managedLookups[ref.key as keyof typeof managedLookups] : undefined;
          const path = `lookup_set_versions[${ref.lookup.id}]`;
          if (ref.lookup.status === "DRAFT") differences.push(parityDifference(`${path}.status`));
          if (!definition || ref.lookup.version !== definition.version) differences.push(parityDifference(`${path}.version`));
          const storedEntries = (entries.get(ref.lookup.id) ?? []).map(({ versionId, ...entry }) => { void versionId; return entry; }).sort((a,b) => a.sortOrder - b.sortOrder || a.key.localeCompare(b.key));
          const expectedEntries = definition ? [...definition.entries].sort((a,b) => a.sortOrder - b.sortOrder || a.key.localeCompare(b.key)) : [];
          if (!definition || !isDeepStrictEqual(storedEntries, expectedEntries)) differences.push(parityDifference(`${path}.lookup_entries`));
        }
      } catch {
        // Calculator errors can contain input text. Never serialize the exception.
        reasons.push(!configured && !isMaintained(family, version) ? "UNSUPPORTED_MODEL" : "CALCULATOR_EXCEPTION");
        differences.push(parityDifference("calculation"));
      }
      if (differences.length && reasons.length === 0) reasons.push("PARITY_MISMATCH");
      const mismatch = differences.length > 0;
      for (const c of [report.totals, modelCount, projectCounts.get(revision.projectId)!]) { c.checked++; c[mismatch ? "mismatches" : "matches"]++; }
      if (mismatch) report.mismatches.push({ projectId: revision.projectId, estimateId: revision.estimateId, revisionId: revision.id,
        revisionNumber: revision.revisionNumber, projectSequence: revision.projectSequence, modelVersionId: revision.modelVersionId,
        family: reportLabel(family), version: reportLabel(version), reasons, differences });
    }
    report.metadataUncheckedModelVersionIds = report.models.filter(m => m.metadata !== "CHECKED").map(m => m.modelVersionId);
    return report;
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
