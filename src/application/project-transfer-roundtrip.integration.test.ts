import { readSyntheticRoot, retireSyntheticRoot } from "@/application/synthetic-root";
import { isDeepStrictEqual } from "node:util";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BaselineService } from "@/application/baseline-service";
import { createApprovedLegacyDefinitions } from "@/application/legacy-definitions";
import { seedSyntheticProject } from "@/application/synthetic-project";
import { PlanningService } from "@/application/planning-service";
import { ProjectExportService } from "@/application/project-export-service";
import { ProjectImportService } from "@/application/project-import-service";
import { ProjectService } from "@/application/project-service";
import { seedExampleWorkspace } from "@/application/synthetic-workspace";
import { seedCalculationReviewWorkspace } from "@/application/synthetic-review-workspace";
import { seedEditingWorkspace } from "@/application/synthetic-editing-workspace";
import { seedBaselineDeltaWorkspace } from "@/application/synthetic-delta-workspace";
import type { ProjectTransferDocument, TransferPhase, TransferScopeItem, TransferWorkPackage } from "@/contracts/project-transfer";
import type { ScopeSigmaDatabase } from "@/db/client";
import * as schema from "@/db/schema";
import { CURRENT_CALCULATOR_VERSION, managedModels } from "@/domain/calculators/registry";
import { directHoursComponentManifest } from "@/domain/calculators/versions/260722-v1/direct-hours";
import { legacyPspComponentManifest } from "@/domain/calculators/versions/260722-v1/legacy-psp";
import { createSyntheticDataset } from "@/domain/fixtures/synthetic-project";
import { newUuidV7 } from "@/shared/uuid";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"]);

function flatten(item?: TransferScopeItem): TransferScopeItem[] {
  return item ? [item, ...(item.type === "GROUP" ? (item.children ?? []).flatMap(flatten) : [])] : [];
}

/** Pair identities by tree position; titles, codes and vocabulary remain part of equality. */
function mapRefs(first: ProjectTransferDocument, second: ProjectTransferDocument) {
  const refs = new Map<string, string>();
  const phases = (a: TransferPhase[], b: TransferPhase[]) => {
    expect(b).toHaveLength(a.length);
    a.forEach((phase, index) => { refs.set(phase.ref, b[index]!.ref); phases(phase.children ?? [], b[index]!.children ?? []); });
  };
  phases(first.phases ?? [], second.phases ?? []);
  const a = flatten(first.scope), b = flatten(second.scope);
  expect(b).toHaveLength(a.length);
  a.forEach((item, index) => { expect(b[index]!.type).toBe(item.type); refs.set(item.ref, b[index]!.ref); });
  return JSON.parse(JSON.stringify(first, (key, value) => (key === "ref" || key === "phase") && typeof value === "string" ? refs.get(value) ?? value : value)) as ProjectTransferDocument;
}

function comparable(document: ProjectTransferDocument) {
  const copy = structuredClone(document);
  delete copy.source;
  copy.project = { ...copy.project, code: "<new code>", name: "<new name>" };
  return copy;
}

function differingPaths(a: unknown, b: unknown, path = ""): string[] {
  if (isDeepStrictEqual(a, b)) return [];
  if (a !== null && b !== null && typeof a === "object" && typeof b === "object") {
    const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
    return [...new Set([...Object.keys(left), ...Object.keys(right)])].sort()
      .flatMap(key => differingPaths(left[key], right[key], `${path}/${key}`));
  }
  return [path];
}

describe.sequential("project transfer export → import → export round trip", () => {
  let pool: Pool, admin: Pool, database: ScopeSigmaDatabase;
  beforeAll(() => {
    admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    pool = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL });
    database = drizzle({ client: pool, schema });
  });
  beforeEach(async () => { await admin.query("truncate users, calculation_model_families, lookup_sets cascade"); });
  afterAll(async () => { await pool.end(); await admin.end(); });
  async function setup(code: string) {
    const projects = new ProjectService(database), planning = new PlanningService(database);
    const actor = { ...await projects.ensureLocalUser({ externalKey: `roundtrip-${newUuidV7()}`, name: "Round trip fixture author" }), assurance: "LOCAL_UNVERIFIED" as const };
    const { projectId } = await projects.createProject({ code, name: "Round trip source", requestId: newUuidV7(), actor });
    const change = await projects.createChangeSet({ projectId, requestId: newUuidV7(), actor, reasonCode: "OTHER", internalReason: "Round trip fixture", sourceType: "SYSTEM" });
    const command = () => ({ projectId, actor, changeSetId: change.entityId, requestId: newUuidV7() });
    return { projects, planning, actor, projectId, command };
  }
  async function roundTrip(projectId: string, expectedWarnings: (document: ProjectTransferDocument) => string[], baselineable?: boolean) {
    const first = await new ProjectExportService(database).export(projectId);
    expect(first.warnings).toEqual([]);
    const importer = new ProjectImportService(database), content = JSON.stringify(first.document);
    const identity = { code: `COPY-${newUuidV7()}`, name: "Imported copy" };
    const preview = await importer.preview({ content, ...identity });
    expect(preview.errors).toEqual([]);
    const warnings = expectedWarnings(first.document);
    expect(preview.warnings.map(warning => warning.id).sort()).toEqual([...warnings].sort());
    const user = await new ProjectService(database).ensureLocalUser({ externalKey: `importer-${newUuidV7()}`, name: "Round trip importer" });
    const result = await importer.commit({ content, ...identity, requestId: newUuidV7(), actor: { ...user, assurance: "LOCAL_UNVERIFIED" },
      sha256: preview.sha256, fingerprint: preview.fingerprint, acknowledgedWarningIds: warnings,
      changeSet: { reasonCode: "OTHER", internalReason: "Round trip acceptance" } });
    const baselines = new BaselineService(database), sourcePreflight = await baselines.preflight(projectId), importedPreflight = await baselines.preflight(result.projectId);
    if (baselineable !== undefined) expect({ source: sourcePreflight.valid, imported: importedPreflight.valid }).toEqual({ source: baselineable, imported: baselineable });
    // Content issues must match; an existing baseline at the source sequence is history, which import excludes.
    const issueSet = (issues: { code: string; message: string }[]) => issues.filter(issue => issue.code !== "BASELINE_ALREADY_EXISTS").map(issue => `${issue.code}: ${issue.message}`).sort();
    expect(issueSet(importedPreflight.issues)).toEqual(issueSet(sourcePreflight.issues));
    expect(importedPreflight.valid).toBe(issueSet(sourcePreflight.issues).length === 0);
    const second = await new ProjectExportService(database, { clock: () => new Date("2026-10-31T12:00:00Z") }).export(result.projectId);
    const repeated = await new ProjectExportService(database, { clock: () => new Date("2026-10-31T13:00:00Z") }).export(result.projectId);
    expect(second.document.source!.exportedAt).not.toBe(repeated.document.source!.exportedAt);
    repeated.document.source!.exportedAt = second.document.source!.exportedAt;
    // Same imported project keeps even its refs exactly; only the clock changes.
    expect(repeated).toEqual(second);
    return { first: mapRefs(first.document, second.document), second: second.document, preview };
  }
  async function currentRoundTrip(projectId: string, warnings: (document: ProjectTransferDocument) => string[] = () => [], baselineable?: boolean) {
    const result = await roundTrip(projectId, warnings, baselineable);
    expect(result.preview.warnings.some(warning => warning.rule === "W3")).toBe(false);
    expect(comparable(result.second)).toEqual(comparable(result.first));
    return result.first;
  }
  it.each([
    ["Scope example", seedExampleWorkspace], ["Estimates example", seedCalculationReviewWorkspace],
    ["Editing", seedEditingWorkspace], ["Baseline Delta", seedBaselineDeltaWorkspace],
  ] as const)("round trips the current %s synthetic workspace without W3", async (_label, seed) => {
    const source = await seed(database);
    await currentRoundTrip(source.projectId, document => flatten(document.scope)
      .filter(item => item.type === "WORK_PACKAGE" && !item.estimate).map(item => `W5:scope:${item.ref}`));
  });
  it("round trips nested milestone flags and labels", async () => {
    const f = await setup("ROUNDTRIP-MILESTONES");
    const phaseValues = { sortOrder: 0, startDate: "2026-11-02", finishDate: "2026-11-13", workingDurationMinutes: null };
    const parent = await f.planning.createPhase({ ...f.command(), ...phaseValues, parentPhaseId: null, name: "M1 - Build",
      endsWithMilestone: true, milestoneLabel: " MHO " });
    await f.planning.createPhase({ ...f.command(), ...phaseValues, parentPhaseId: parent.entityId, name: "M1 - Assembly", endsWithMilestone: true });
    const document = await currentRoundTrip(f.projectId);
    expect(document.phases).toMatchObject([{ name: "M1 - Build", endsWithMilestone: true, milestoneLabel: "MHO",
      children: [{ name: "M1 - Assembly", endsWithMilestone: true }] }]);
    expect(document.phases?.[0]?.children?.[0]).not.toHaveProperty("milestoneLabel");
  });
  it("round trips a project without scope exactly", async () => {
    const source = await setup("ROUNDTRIP-EMPTY");
    await retireSyntheticRoot(source.projects, source.command());
    const document = await currentRoundTrip(source.projectId);
    expect(document).not.toHaveProperty("scope");
  });
  it("round trips multiline and widened legacy text, padded codes, override and direct-formula provenance", async () => {
    const f = await setup("ROUNDTRIP-LEGACY-TEXT");
    const payload = createSyntheticDataset();
    payload.rows[0]!.description = "Synthetic legacy description\nwith a second line";
    const row = payload.rows.find(row => row.nodeType === "WORK_PACKAGE")!;
    const title = "Synthetic long legacy title ".repeat(25).trim(), machine = "Synthetic long machine ".repeat(8).trim();
    const tag = "Synthetic long legacy feature ".repeat(10).trim();
    row.title = title; row.outlineCode = "  legacy-outline  ";
    row.dimensions.machine = `${machine}\nSecond line`;
    row.tags = [{ category: "legacy_mvp", name: tag }];
    await seedSyntheticProject(database, { projectId: f.projectId, requestId: newUuidV7(), actor: f.actor, dataset: payload });
    const document = await currentRoundTrip(f.projectId);
    const packages = flatten(document.scope).filter(item => item.type === "WORK_PACKAGE");
    expect(packages.find(item => item.title === title)).toMatchObject({ outlineCode: "  legacy-outline  ", tags: [{ category: "legacy_mvp", name: tag }], dimensionValues: expect.arrayContaining([{ dimension: "machine", value: `${machine}\nSecond line` }]) });
    expect(JSON.stringify(document)).toContain("Synthetic legacy description\\nwith a second line");
    expect(packages.find(item => item.title === "Sanitized manual override")!.estimate!.inputs).toHaveProperty("selectedEffortOverride");
    expect(packages.find(item => item.title === "Sanitized direct formula M1")!.estimate!.inputs).toMatchObject({ sourceKind: "DIRECT_FORMULA", sourceFormula: "7.5*5" });
  });
  it("round trips multi-value and empty dimensions, both resource kinds, W2, zero effort, W4 and W5", async () => {
    const f = await setup("ROUNDTRIP-DETAILS");
    const definitions = await createApprovedLegacyDefinitions(database, f.actor);
    const root = await readSyntheticRoot(database, f.projectId);
    await f.projects.createDimension({ ...f.command(), key: "empty", name: "Empty", isMultiValue: false });
    const dimension = await f.projects.createDimension({ ...f.command(), key: "machines", name: "Machines", isMultiValue: true });
    const values = [];
    for (const [sortOrder, key] of ["A", "B"].entries()) values.push(await f.projects.createDimensionValue({ ...f.command(), dimensionId: dimension.entityId, key, label: `Machine ${key}`, sortOrder }));
    const parent = await f.planning.createPhase({ ...f.command(), name: "Engineering", parentPhaseId: null, sortOrder: 0, startDate: null, finishDate: null, workingDurationMinutes: "9600" });
    await f.planning.createPhase({ ...f.command(), name: "Design", parentPhaseId: parent.entityId, sortOrder: 0, startDate: null, finishDate: null, workingDurationMinutes: "120.5" });
    const [phase] = await database.select().from(schema.phaseRevisions).where(eq(schema.phaseRevisions.phaseId, parent.entityId));
    const resource = await f.planning.createResourceType({ ...f.command(), key: "PLC", name: "PLC", sortOrder: 0 });
    const wp = await f.projects.createWorkPackage({ ...f.command(), title: "Parent allocation", outlineCode: "duplicate", parentScopeItemId: root.scopeItemId, sortOrder: 0, dimensionValueIds: values.map(value => value.entityId), resourceAssignments: [
      { resourceTypeId: resource.entityId, phaseId: parent.entityId, phaseRevisionId: phase!.id, assignmentUnits: "0.1250", sortOrder: 0 },
      { resourceTypeId: resource.entityId, phaseId: null, phaseRevisionId: null, assignmentUnits: null, sortOrder: 1 },
    ] });
    await f.planning.createCalculatedEstimate({ ...f.command(), scopeItemId: wp.entityId, modelVersionId: definitions.modelVersionIds.directHours,
      inputsJson: { directEffortHours: "12.5", commercialMode: "EFFORT_DRIVEN", sourceKind: "DIRECT", sourceFormula: null }, lookupSetVersionIds: [],
      allocations: [{ phaseId: parent.entityId, phaseRevisionId: phase!.id, allocationTargetKey: "direct_hours/direct_effort", basisType: "HOURS", basisValue: "12.5", resolvedHours: "12.5", sortOrder: 0 }] });
    const zero = await f.projects.createWorkPackage({ ...f.command(), title: "Zero effort", outlineCode: "duplicate", parentScopeItemId: root.scopeItemId, sortOrder: 1 });
    await f.planning.createCalculatedEstimate({ ...f.command(), scopeItemId: zero.entityId, modelVersionId: definitions.modelVersionIds.directHours,
      inputsJson: { directEffortHours: "0", commercialMode: "EFFORT_DRIVEN", sourceKind: "DIRECT", sourceFormula: null }, lookupSetVersionIds: [], allocations: [] });
    // First prove the complete source and copy are both baselineable.
    await currentRoundTrip(f.projectId, document => [`W2:scope:${flatten(document.scope)[1]!.ref}`, `W4:scope:${flatten(document.scope)[2]!.ref}`], true);
    // Then prove incomplete scope is preserved with its explicit warning.
    await f.projects.createWorkPackage({ ...f.command(), title: "Estimate pending", parentScopeItemId: root.scopeItemId, sortOrder: 2 });
    await currentRoundTrip(f.projectId, document => {
      const items = flatten(document.scope);
      return [`W2:scope:${items[1]!.ref}`, `W4:scope:${items[2]!.ref}`, `W5:scope:${items[3]!.ref}`];
    }, false);
  });
  it("round trips historical v1 estimates with only the explicitly listed per-item W3 differences", async () => {
    const f = await setup("ROUNDTRIP-V1");
    const currentLegacy = { ...managedModels.legacy_psp }, currentDirect = { ...managedModels.direct_hours };
    try {
      // Same former-publication technique as project-export.integration.test.ts.
      Object.assign(managedModels.legacy_psp, { version: "260722-v1", componentManifestJson: legacyPspComponentManifest, implementationReference: "src/domain/calculators/versions/260722-v1/legacy-psp.ts" });
      Object.assign(managedModels.direct_hours, { version: "260722-v1", componentManifestJson: directHoursComponentManifest, implementationReference: "src/domain/calculators/versions/260722-v1/direct-hours.ts" });
      const definitions = await createApprovedLegacyDefinitions(database, f.actor);
      const root = await readSyntheticRoot(database, f.projectId);
      const phase = await f.planning.createPhase({ ...f.command(), name: "Historical phase", parentPhaseId: null, sortOrder: 0, startDate: null, finishDate: null, workingDurationMinutes: null });
      const [revision] = await database.select().from(schema.phaseRevisions).where(eq(schema.phaseRevisions.phaseId, phase.entityId));
      const cases = [
        { title: "Historical numeric size", model: "legacy_psp" as const, hours: "13", inputs: { workPackageType: "PLC SW/HW Configuration", sizeOrDirectHours: "12.5", commercialMode: "EFFORT_DRIVEN" } },
        { title: "Historical blank type override", model: "legacy_psp" as const, hours: "3.125", inputs: { workPackageType: "", sizeOrDirectHours: "0.125", commercialMode: "EFFORT_DRIVEN", selectedEffortOverride: { hours: "3.125", reason: "Historic override", sourceFormula: "=A1/8" } } },
        { title: "Historical lookup", model: "legacy_psp" as const, hours: "20", inputs: { workPackageType: "PLC SW/HW Configuration", sizeOrDirectHours: "M", commercialMode: "EFFORT_DRIVEN" } },
        { title: "Historical direct formula", model: "direct_hours" as const, hours: "37.5", inputs: { directEffortHours: "37.5", commercialMode: "FIXED", commercialBufferRate: "0.2", sourceKind: "DIRECT_FORMULA", sourceFormula: "7.5*5" } },
      ];
      for (const [sortOrder, item] of cases.entries()) {
        const wp = await f.projects.createWorkPackage({ ...f.command(), title: item.title, parentScopeItemId: root.scopeItemId, sortOrder });
        await f.planning.createCalculatedEstimate({ ...f.command(), scopeItemId: wp.entityId, modelVersionId: item.model === "legacy_psp" ? definitions.modelVersionIds.legacyPsp : definitions.modelVersionIds.directHours,
          inputsJson: item.inputs, lookupSetVersionIds: item.model === "legacy_psp" ? Object.values(definitions.lookupVersionIds) : [],
          allocations: [{ phaseId: phase.entityId, phaseRevisionId: revision!.id, allocationTargetKey: item.model === "legacy_psp" ? "legacy_psp/selected_expected_effort" : "direct_hours/direct_effort", basisType: "HOURS", basisValue: item.hours, resolvedHours: item.hours, sortOrder: 0 }] });
      }
    } finally { Object.assign(managedModels.legacy_psp, currentLegacy); Object.assign(managedModels.direct_hours, currentDirect); }
    const { first, second } = await roundTrip(f.projectId, document => flatten(document.scope).filter(item => item.type === "WORK_PACKAGE").map(item => `W3:scope:${item.ref}`));
    const expectedPaths: Record<string, string[]> = {
      "Historical numeric size": ["/estimate/calculatorVersion", "/estimate/inputs/sizeOrDirectHours"],
      "Historical blank type override": ["/estimate/calculatorVersion", "/estimate/inputs/selectedEffortOverride/hours", "/estimate/inputs/sizeOrDirectHours"],
      "Historical lookup": ["/estimate/calculatorVersion"],
      "Historical direct formula": ["/estimate/calculatorVersion"],
    };
    const afterItems = flatten(second.scope);
    const expected = comparable(first);
    for (const [index, item] of flatten(expected.scope).entries()) {
      const after = afterItems[index]!;
      if (item.type !== "WORK_PACKAGE") continue;
      expect(differingPaths(item, after), `W3 differing paths for ${item.title}`).toEqual(expectedPaths[item.title]);
      expect(item.estimate!.calculatorVersion).toBe("260722-v1");
      expect((after as TransferWorkPackage).estimate!.calculatorVersion).toBe(CURRENT_CALCULATOR_VERSION);
      expect((after as TransferWorkPackage).estimate!.calculated, `${item.title} recalculated totals`).toEqual(item.estimate!.calculated);
      expect((after as TransferWorkPackage).estimate!.phaseAllocation, `${item.title} allocation rows`).toEqual(item.estimate!.phaseAllocation);
      console.info("V1 round trip differences", { item: item.title, paths: differingPaths(item, after) });
      // Only normalised inputs and version can differ in these genuine v1 fixtures.
      item.estimate!.calculatorVersion = CURRENT_CALCULATOR_VERSION;
      if (item.estimate!.model === "legacy_psp" && item.title === "Historical numeric size") item.estimate!.inputs.sizeOrDirectHours = "12.500000";
      if (item.estimate!.model === "legacy_psp" && item.title === "Historical blank type override") {
        item.estimate!.inputs.sizeOrDirectHours = "0.125000";
        item.estimate!.inputs.selectedEffortOverride = { hours: "3.125000", reason: "Historic override", sourceFormula: "=A1/8" };
      }
      expect(after, `Every other field for ${item.title}`).toEqual(item);
    }
    expect(comparable(second)).toEqual(expected);
  });
});
