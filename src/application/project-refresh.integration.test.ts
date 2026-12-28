import { TEST_FIXTURE_POOL_MAX } from "@/db/pool-limits";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScopeSigmaDatabase, ScopeSigmaTransaction } from "@/db/client";
import * as t from "@/db/schema";
import { PlanningService } from "./planning-service";
import { ProjectService } from "./project-service";
import { localAccess } from "./project-access";
import { changeSetEvents, projectHistory } from "./project-history-queries";
import { ProjectImportService } from "./project-import-service";
import { ProjectRefreshService, type RefreshCommitInput } from "./project-refresh-service";
import { EditingService } from "./editing-service";
import { vocabularyAtSequence } from "./vocabulary-queries";
import { ProjectExportService, readProjectExportSnapshot } from "./project-export-service";
import { mapProjectExport } from "./project-export-mapping";
import { checkRecalculationParity } from "./recalculation-parity";
import { PERT_VERSION } from "@/domain/calculators/versions/261124-v1/pert";
import { SERVICE_VERSION } from "@/domain/calculators/versions/261202-v1/service";
import { ADMIN_DURATION_VERSION } from "@/domain/calculators/versions/261202-v1/admin-duration";
import { BaselineService } from "./baseline-service";
import { BaselineQueries } from "./baseline-queries";
import { handleProjectRefresh } from "./project-refresh-http";
import { refreshFixture } from "@/domain/project-refresh/fixtures";
import { scopeMap } from "@/domain/project-refresh/units";
import type { ProjectTransferDocument, TransferGroup, TransferScopeItem, TransferWorkPackage } from "@/contracts/project-transfer";
import { newUuidV7 } from "@/shared/uuid";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"]);

describe.sequential("atomic project refresh under the restricted application role", () => {
  let admin: Pool, pool: Pool, db: ScopeSigmaDatabase, service: ProjectRefreshService, actor: { userId: string; assurance: "LOCAL_UNVERIFIED" }, projectId: string, changeSetId: string, original: ProjectTransferDocument;
  beforeAll(() => { admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL }); pool = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL, max: TEST_FIXTURE_POOL_MAX }); db = drizzle({ client: pool, schema: t }); service = new ProjectRefreshService(db); });
  beforeEach(async () => {
    await admin.query("truncate users,calculation_model_families,lookup_sets restart identity cascade");
    actor = { ...await new ProjectService(db).ensureLocalUser({ externalKey: "refresh-test", name: "Refresh tester" }), assurance: "LOCAL_UNVERIFIED" };
    const fixture = refreshFixture();
    const fixtureX = ((fixture.scope!.children![0] as TransferGroup).children![0] as TransferWorkPackage), fixtureY = ((fixture.scope!.children![1] as TransferGroup).children![0] as TransferWorkPackage);
    fixtureX.resources = [{ resourceType: "SW", phase: fixture.phases![0]!.ref, percent: "20" }, { resourceType: "SW", phase: fixture.phases![1]!.ref, percent: "30" }];
    fixtureX.estimate!.phaseAllocation.rows = fixture.phases!.map(p => ({ phase: p.ref, value: "5" }));
    fixtureY.estimate = { model: "legacy_psp", inputs: { workPackageType: "Robot task", sizeOrDirectHours: "M", commercialMode: "EFFORT_DRIVEN" }, phaseAllocation: { mode: "PERCENT", rows: [{ phase: fixture.phases![0]!.ref, value: "100" }] } };
    const importer = new ProjectImportService(db), content = JSON.stringify(fixture), p = await importer.preview({ content }); expect(p.errors).toEqual([]);
    const result = await importer.commit({ content, code: p.project!.code, name: p.project!.name, requestId: newUuidV7(), actor, sha256: p.sha256, fingerprint: p.fingerprint, acknowledgedWarningIds: p.warnings.map(w => w.id), changeSet: { reasonCode: "OTHER", internalReason: "Refresh acceptance fixture" } });
    projectId = result.projectId;
    changeSetId = (await new ProjectService(db).createChangeSet({ projectId, requestId: newUuidV7(), actor, code: "MANUAL", reasonCode: "OTHER", internalReason: "Local refresh test edits", sourceType: "MANUAL" })).entityId;
    original = (await new ProjectExportService(db).export(projectId)).document;
  });

  it.each(["duplicate", "unicode"] as const)("does not expand unvalidated file labels after an early %s refusal", kind => {
    const phases = JSON.stringify(Array(50_000).fill(null));
    const content = kind === "duplicate" ? `{"duplicate":0,"duplicate":1,"phases":${phases}}`
      : `{"text":"${String.fromCharCode(0xD800)}","phases":${phases}}`;
    return service.preview(projectId, { content }).then(preview => {
      expect(preview.errors.map(e => e.rule)).toContain("E1");
      expect(Object.keys(preview.names!.locations).length).toBeLessThan(100);
    });
  });
  afterAll(async () => { await pool.end(); await admin.end(); });
  const file = () => structuredClone(original);
  const wp = (d: ProjectTransferDocument, title = "X") => rawNode(d, title) as TransferWorkPackage;
  function rawNode(d: ProjectTransferDocument, title: string): TransferScopeItem { const pending: TransferScopeItem[] = [d.scope!]; while (pending.length) { const n = pending.pop()!; if (n.title === title) return n; if (n.type === "GROUP") pending.push(...n.children ?? []); } throw new Error("Missing node"); }
  async function command(d = file(), resolutions = {}): Promise<RefreshCommitInput> {
    const content = JSON.stringify(d), p = await service.preview(projectId, { content, resolutions });
    return { projectId, content, requestId: newUuidV7(), actor, sha256: p.sha256, fingerprint: p.fingerprint, observedSequence: p.observedSequence, resolutions: p.resolutions, acknowledgedWarningIds: p.warnings.map(w => w.id), changeSet: { reasonCode: "OTHER", internalReason: "Apply reviewed refresh" } };
  }
  async function localEdit(title = "X", patch: Parameters<ProjectService["reviseScopeItem"]>[0]["patch"] = { title: "Local X" }) {
    const target = [...scopeMap((await new ProjectExportService(db).export(projectId)).document).values()].find(r => r.data.title === title)!;
    const id = target.data.ref.slice(2), [stable] = await db.select().from(t.scopeItems).where(eq(t.scopeItems.id, id));
    return new ProjectService(db).reviseScopeItem({ projectId, requestId: newUuidV7(), actor, changeSetId, scopeItemId: id, baseRevisionId: stable!.currentRevisionId, patch });
  }
  it("keeps unstated actual effort in older refresh files and applies explicit null", async () => {
    await localEdit("X", { actualEffortHours: "12.500001" });
    const d = file(); delete wp(d).actualEffortHours; wp(d).description = "Refresh other field";
    await service.commit(await command(d));
    let exported = (await new ProjectExportService(db).export(projectId)).document;
    expect(wp(exported).actualEffortHours).toBe("12.500001");
    exported = structuredClone(exported); wp(exported).actualEffortHours = null;
    const preview = await service.preview(projectId, { content: JSON.stringify(exported) });
    expect(preview.changes.some(c => c.units.some(u => u.unit === "actualEffortHours"))).toBe(true);
    await service.commit(await command(exported));
    expect(wp((await new ProjectExportService(db).export(projectId)).document).actualEffortHours).toBeNull();
  });
  it("keeps unstated completion in older refresh files and lists a changed value in the preview (ADR-104)", async () => {
    await localEdit("X", { completionPercent: "40", contractType: "FIXED_PRICE" });
    const d = file(); delete wp(d).completionPercent; wp(d).description = "Refresh another field";
    await service.commit(await command(d));
    let exported = (await new ProjectExportService(db).export(projectId)).document;
    expect(wp(exported)).toMatchObject({ completionPercent: "40", contractType: "FIXED_PRICE" });
    exported = structuredClone(exported); Object.assign(wp(exported), { completionPercent: "75.25", contractType: "EFFORT_BASED" });
    const preview = await service.preview(projectId, { content: JSON.stringify(exported) });
    expect(preview.changes.some(c => c.units.some(u => u.unit === "completionPercent"))).toBe(true);
    await service.commit(await command(exported));
    expect(wp((await new ProjectExportService(db).export(projectId)).document)).toMatchObject({ completionPercent: "75.25", contractType: "EFFORT_BASED" });
  });
  it("refreshes, exports, imports and replays a PERT estimate", async () => {
    const d = file();
    const lines = [{ label: "001", optimisticHours: "8", mostLikelyHours: "10", pessimisticHours: "18" }];
    wp(d).estimate = { model: "pert", inputs: { confidenceLevel: "P80", lines },
      phaseAllocation: { mode: "PERCENT", rows: [{ phase: d.phases![0]!.ref, value: "100" }] } };
    const preview = await service.preview(projectId, { content: JSON.stringify(d) });
    expect(preview.errors).toEqual([]);
    await service.commit(await command(d));
    const exported = (await new ProjectExportService(db).export(projectId)).document;
    const estimate = wp(exported).estimate!;
    expect(exported.formatVersion).toBe("1.8");
    expect(estimate).toMatchObject({ model: "pert", calculatorVersion: PERT_VERSION, calculated: {
      expectedEffortHours: "11", contingencyHours: "1.402667", commercialBufferHours: "0", quotedEffortHours: "12.402667",
    }, inputs: { confidenceLevel: "P80", lines: [{ label: "001", optimisticHours: "8.000000", mostLikelyHours: "10.000000", pessimisticHours: "18.000000" }] } });

    const unchanged = structuredClone(exported);
    Object.assign(wp(unchanged).estimate!.inputs, { lines });
    wp(unchanged).description = "Same estimate, shorter decimal strings";
    const repeated = await service.preview(projectId, { content: JSON.stringify(unchanged) });
    expect(repeated.errors).toEqual([]);
    expect(repeated.changes.flatMap(change => change.labels)).not.toContain("RE_ESTIMATED");

    const changed = structuredClone(unchanged);
    Object.assign(wp(changed).estimate!.inputs, { lines: [{ ...lines[0], label: "1" }] });
    const labelChange = await service.preview(projectId, { content: JSON.stringify(changed) });
    expect(labelChange.changes.flatMap(change => change.labels)).toContain("RE_ESTIMATED");

    const importer = new ProjectImportService(db);
    const content = JSON.stringify(exported), identity = { code: "PERT-COPY", name: "PERT copy" };
    const p = await importer.preview({ content, ...identity });
    expect(p.errors).toEqual([]);
    const copy = await importer.commit({ content, ...identity, requestId: newUuidV7(), actor,
      sha256: p.sha256, fingerprint: p.fingerprint, acknowledgedWarningIds: p.warnings.map(warning => warning.id),
      changeSet: { reasonCode: "OTHER", internalReason: "Copy PERT fixture" } });
    const copied = wp((await new ProjectExportService(db).export(copy.projectId)).document).estimate!;
    expect(copied.inputs).toEqual(estimate.inputs);
    expect(copied.calculated).toEqual(estimate.calculated);
    const parity = await checkRecalculationParity(db);
    expect(parity.mismatches).toEqual([]);
    expect(parity.models).toContainEqual(expect.objectContaining({ family: "pert", version: PERT_VERSION, metadata: "CHECKED", matches: 2 }));
  });
  it("refreshes, exports, imports and replays Service and Admin duration estimates (ADR-108)", async () => {
    const d = file(), phase = d.phases![0]!.ref;
    wp(d, "X").estimate = { model: "service", inputs: { baseHours: "10", complexity: "MEDIUM", experienced: true, fteCount: "2", machineTimeNeeded: true, commercialMode: "FIXED", commercialBufferRate: "0.1" },
      phaseAllocation: { mode: "PERCENT", rows: [{ phase, value: "100" }] } };
    wp(d, "Y").estimate = { model: "admin_duration", inputs: { hoursPerWeek: "40", durationWorkingDays: "10", fteCount: "1", shareRatio: "0.5", commercialMode: "EFFORT_DRIVEN", commercialBufferRate: null },
      phaseAllocation: { mode: "HOURS", rows: [{ phase, value: "40" }] } };
    const preview = await service.preview(projectId, { content: JSON.stringify(d) });
    expect(preview.errors).toEqual([]);
    await service.commit(await command(d));
    const exported = (await new ProjectExportService(db).export(projectId)).document;
    expect(exported.formatVersion).toBe("1.8");
    expect(wp(exported, "X").estimate).toMatchObject({ model: "service", calculatorVersion: SERVICE_VERSION,
      calculated: { expectedEffortHours: "20", commercialBufferHours: "2", quotedEffortHours: "22" },
      inputs: { complexity: "MEDIUM", experienced: true, machineTimeNeeded: true, commercialMode: "FIXED" } });
    expect(wp(exported, "Y").estimate).toMatchObject({ model: "admin_duration", calculatorVersion: ADMIN_DURATION_VERSION,
      calculated: { expectedEffortHours: "40", quotedEffortHours: "40" }, inputs: { commercialMode: "EFFORT_DRIVEN" } });

    const repeated = await service.preview(projectId, { content: JSON.stringify(exported) });
    expect(repeated.errors).toEqual([]);
    expect(repeated.changes.flatMap(change => change.labels)).not.toContain("RE_ESTIMATED");
    const changed = structuredClone(exported);
    Object.assign(wp(changed, "X").estimate!.inputs, { complexity: "HIGH" });
    expect((await service.preview(projectId, { content: JSON.stringify(changed) })).changes.flatMap(change => change.labels)).toContain("RE_ESTIMATED");

    const importer = new ProjectImportService(db);
    const content = JSON.stringify(exported), identity = { code: "ADR108-COPY", name: "ADR-108 copy" };
    const p = await importer.preview({ content, ...identity });
    expect(p.errors).toEqual([]);
    const copy = await importer.commit({ content, ...identity, requestId: newUuidV7(), actor,
      sha256: p.sha256, fingerprint: p.fingerprint, acknowledgedWarningIds: p.warnings.map(warning => warning.id),
      changeSet: { reasonCode: "OTHER", internalReason: "Copy ADR-108 fixture" } });
    const copied = (await new ProjectExportService(db).export(copy.projectId)).document;
    for (const title of ["X", "Y"]) {
      expect(wp(copied, title).estimate!.inputs).toEqual(wp(exported, title).estimate!.inputs);
      expect(wp(copied, title).estimate!.calculated).toEqual(wp(exported, title).estimate!.calculated);
    }
    const parity = await checkRecalculationParity(db);
    expect(parity.mismatches).toEqual([]);
    expect(parity.models).toContainEqual(expect.objectContaining({ family: "service", version: SERVICE_VERSION, metadata: "CHECKED", matches: 2 }));
    expect(parity.models).toContainEqual(expect.objectContaining({ family: "admin_duration", version: ADMIN_DURATION_VERSION, metadata: "CHECKED", matches: 2 }));
  });

  async function counts() { const { rows } = await admin.query<{ tablename: string }>("select tablename from pg_tables where schemaname='public' order by tablename"); return Promise.all(rows.map(async r => [r.tablename, (await admin.query(`select count(*)::int as n from "${r.tablename.replaceAll('"', '""')}"`)).rows[0].n])); }
  const vocabularyKinds = ["TAG", "DIMENSION_VALUE", "RESOURCE_TYPE"] as const;
  type VocabularyKind = typeof vocabularyKinds[number];
  async function vocabularyRow(kind: VocabularyKind) {
    if (kind === "TAG") return (await db.select().from(t.tags).where(eq(t.tags.projectId, projectId)))[0]!;
    if (kind === "DIMENSION_VALUE") return (await db.select().from(t.projectDimensionValues).where(and(eq(t.projectDimensionValues.projectId, projectId), eq(t.projectDimensionValues.key, "a"))))[0]!;
    return (await db.select().from(t.resourceTypes).where(eq(t.resourceTypes.projectId, projectId)))[0]!;
  }
  function definition(doc: ProjectTransferDocument, kind: VocabularyKind) {
    return kind === "TAG" ? doc.tags![0]! : kind === "DIMENSION_VALUE" ? doc.dimensions![0]!.values.find(v => v.key === "a")! : doc.resourceTypes![0]!;
  }
  async function vocabularyEdit(kind: VocabularyKind, action: "vocabulary.rename" | "vocabulary.retire") {
    const row = await vocabularyRow(kind);
    return new EditingService(db).execute(projectId, { action, kind, id: row.id, baseRevisionId: row.currentRevisionId,
      changeSetId, requestId: newUuidV7(), ...(action === "vocabulary.rename" ? { name: "Renamed choice" } : {}) }, actor);
  }
  it.each(vocabularyKinds.flatMap(kind => ["vocabulary.rename", "vocabulary.retire"].map(action => ({ kind, action: action as "vocabulary.rename" | "vocabulary.retire" }))))("blocks E28 after $action of $kind since S, including unused definitions", async ({ kind, action }) => {
    if (kind === "TAG") expect(await db.select().from(t.scopeItemRevisionTags)).toHaveLength(0);
    if (kind === "DIMENSION_VALUE") expect(await db.select().from(t.scopeItemRevisionDimensionValues)).toHaveLength(0);
    await vocabularyEdit(kind, action);
    const d = file(); wp(d).title = "File X";
    const p = await service.preview(projectId, { content: JSON.stringify(d) });
    expect(p.errors).toContainEqual(expect.objectContaining({ rule: "E28" }));
    await expect(service.commit(await command(d))).rejects.toMatchObject({ httpStatus: 422 });
    expect((await db.select().from(t.projects).where(eq(t.projects.id, projectId)))[0]!.changeSequence).toBe(3);
  });
  it("does not emit E28 when only scope changed since S", async () => {
    await localEdit("Y", { description: "Local edit" });
    const d = file(); wp(d).title = "File X";
    expect((await service.preview(projectId, { content: JSON.stringify(d) })).errors).toEqual([]);
    await service.commit(await command(d));
  });
  it("raises W12 only for real refreshes after the base, not for a manual change set coded REFRESH (ADR-062)", async () => {
    await new ProjectService(db).createChangeSet({ projectId, requestId: newUuidV7(), actor, code: "REFRESH", reasonCode: "OTHER", internalReason: "Manual set coded REFRESH", sourceType: "MANUAL" });
    const d = file(); d.scope!.children!.push({ type: "GROUP", ref: "new-w12", title: "New W12 group" } as TransferScopeItem);
    expect((await service.preview(projectId, { content: JSON.stringify(d) })).warnings.map(w => w.rule)).not.toContain("W12");
    const r = file(); wp(r).title = "Refreshed X"; await service.commit(await command(r));
    expect((await service.preview(projectId, { content: JSON.stringify(d) })).warnings.map(w => w.rule)).toContain("W12");
  });
  it("requires W12 acknowledgement before a re-saved refresh can undo a manual title revert (D-131)", async () => {
    await localEdit("X", { title: "A" });
    const d = (await new ProjectExportService(db).export(projectId)).document, target = wp(d, "A");
    target.title = "B";
    const first = await command(d);
    await service.commit(first);
    await localEdit("B", { title: "A" });

    const content = JSON.stringify(d, null, 2), preview = await service.preview(projectId, { content });
    expect(JSON.parse(content)).toEqual(JSON.parse(first.content));
    expect(preview.sha256).not.toBe(first.sha256);
    expect(preview.errors).toEqual([]);
    expect(preview.warnings.map(w => w.id)).toContain("W12:/source");
    expect(preview.conflicts).toEqual([]);
    expect(preview.changes).toEqual([expect.objectContaining({
      kind: "scope", ref: target.ref, labels: ["RENAMED"],
      units: [{ unit: "title", before: "A", after: "B", origin: "FILE" }],
    })]);

    const before = await counts();
    await expect(service.commit({
      ...first, requestId: newUuidV7(), content, sha256: preview.sha256, fingerprint: preview.fingerprint,
      observedSequence: preview.observedSequence, resolutions: preview.resolutions,
      acknowledgedWarningIds: preview.warnings.map(w => w.id).filter(id => id !== "W12:/source"),
    })).rejects.toMatchObject({ code: "REFRESH_WARNINGS_CHANGED", httpStatus: 409 });
    expect(await counts()).toEqual(before);
    expect((await db.select().from(t.projects).where(eq(t.projects.id, projectId)))[0]!.changeSequence).toBe(preview.observedSequence);
    const after = (await new ProjectExportService(db).export(projectId)).document;
    expect(scopeMap(after).get(target.ref)!.data.title).toBe("A");
  });
  it("refreshes an export made after retirement, preserving carry-over and vocabulary lifecycle", async () => {
    const tag = await vocabularyRow("TAG"), value = await vocabularyRow("DIMENSION_VALUE");
    await localEdit("X", { tagIds: [tag.id], dimensionValueIds: [value.id] });
    for (const kind of vocabularyKinds) await vocabularyEdit(kind, "vocabulary.retire");
    const pointers = await Promise.all(vocabularyKinds.map(vocabularyRow));
    const d = (await new ProjectExportService(db).export(projectId)).document;
    for (const kind of vocabularyKinds) expect(definition(d, kind).retired).toBe(true);
    const target = wp(d); target.title = "Refreshed X"; target.resources = [{ resourceType: "SW", phase: d.phases![1]!.ref, percent: "90" }];
    const p = await service.preview(projectId, { content: JSON.stringify(d) }); expect(p.errors).toEqual([]);
    await service.commit(await command(d));
    const exported = (await new ProjectExportService(db).export(projectId)).document, changed = wp(exported, "Refreshed X");
    expect(changed.tags).toEqual(wp(d, "Refreshed X").tags); expect(changed.dimensionValues).toEqual(wp(d, "Refreshed X").dimensionValues);
    expect(changed.resources).toEqual(wp(d, "Refreshed X").resources);
    expect(await Promise.all(vocabularyKinds.map(vocabularyRow))).toEqual(pointers);
  });
  it.each(vocabularyKinds)("blocks an un-retire attempt for %s without writing", async kind => {
    await vocabularyEdit(kind, "vocabulary.retire");
    const d = (await new ProjectExportService(db).export(projectId)).document;
    delete definition(d, kind).retired; wp(d).title = "File X";
    const p = await service.preview(projectId, { content: JSON.stringify(d) });
    expect(p.errors).toContainEqual(expect.objectContaining({ rule: "E19", message: expect.stringContaining("must stay marked as retired") }));
    expect(p.errors.map(e => e.rule)).not.toContain("E28");
    await expect(service.commit(await command(d))).rejects.toMatchObject({ httpStatus: 422 });
    expect((await vocabularyRow(kind)).lifecycleState).toBe("RETIRED");
  });
  it.each(vocabularyKinds)("blocks retired flags on active and new %s definitions", async kind => {
    const d = file(); definition(d, kind).retired = true; wp(d).title = "File X";
    expect((await service.preview(projectId, { content: JSON.stringify(d) })).errors).toContainEqual(expect.objectContaining({ rule: "E19" }));
    delete definition(d, kind).retired;
    if (kind === "TAG") d.tags!.push({ category: "FEATURE", name: "New", retired: true });
    else if (kind === "DIMENSION_VALUE") d.dimensions![0]!.values.push({ key: "new", label: "New", retired: true });
    else d.resourceTypes!.push({ key: "NEW", name: "New", retired: true });
    expect((await service.preview(projectId, { content: JSON.stringify(d) })).errors).toContainEqual(expect.objectContaining({ rule: "E19" }));
    await expect(service.commit(await command(d))).rejects.toMatchObject({ httpStatus: 422 });
    expect((await vocabularyRow(kind)).lifecycleState).toBe("ACTIVE");
  });
  it.each(vocabularyKinds)("blocks file-added retired %s associations absent from L, naming the item", async kind => {
    await vocabularyEdit(kind, "vocabulary.retire");
    const d = (await new ProjectExportService(db).export(projectId)).document, target = wp(d, "Y");
    if (kind === "TAG") target.tags = d.tags!.map(({ category, name }) => ({ category, name }));
    else if (kind === "DIMENSION_VALUE") target.dimensionValues = [{ dimension: "machine", value: "a" }];
    else target.resources = [{ resourceType: "SW", phase: d.phases![0]!.ref, percent: "20" }];
    const p = await service.preview(projectId, { content: JSON.stringify(d) });
    expect(p.errors).toContainEqual(expect.objectContaining({ rule: "E22", message: expect.stringContaining('Item "Y" cannot add retired') }));
    expect(p.errors.map(e => e.rule)).not.toContain("E28");
    await expect(service.commit(await command(d))).rejects.toMatchObject({ httpStatus: 422 });
  });
  it("records exact birth and originals for unused refresh definitions, and gates a later unused resource rename", async () => {
    const d = file(); d.resourceTypes!.push({ key: "UNUSED", name: "Unused resource" });
    d.tags!.push({ category: "FEATURE", name: "Unused tag" }); d.dimensions![0]!.values.push({ key: "unused", label: "Unused value" });
    const committed = await service.commit(await command(d));
    const resource = (await db.select().from(t.resourceTypes).where(and(eq(t.resourceTypes.projectId, projectId), eq(t.resourceTypes.key, "UNUSED"))))[0]!;
    const tag = (await db.select().from(t.tags).where(and(eq(t.tags.projectId, projectId), eq(t.tags.name, "Unused tag"))))[0]!;
    const value = (await db.select().from(t.projectDimensionValues).where(and(eq(t.projectDimensionValues.projectId, projectId), eq(t.projectDimensionValues.key, "unused"))))[0]!;
    expect(resource.originalName).toBe(resource.name); expect(tag.originalName).toBe(tag.name); expect(value.originalLabel).toBe(value.label);
    const events = await db.select().from(t.auditEvents).where(and(eq(t.auditEvents.projectId, projectId), eq(t.auditEvents.projectSequence, committed.committedSequence)));
    for (const [entry, eventType] of [[resource, "RESOURCE_TYPE_CREATED"], [tag, "TAG_CREATED"], [value, "DIMENSION_VALUE_CREATED"]] as const) {
      expect(events).toContainEqual(expect.objectContaining({ eventType, subjectId: entry.id, subjectRevisionId: null, changeSetId: committed.changeSetId }));
    }
    const old = await vocabularyAtSequence(db, projectId, original.source!.changeSequence!);
    expect(old.resourceTypes.map(r => r.id)).not.toContain(resource.id); expect(old.tags.map(r => r.id)).not.toContain(tag.id); expect(old.dimensionValues.map(r => r.id)).not.toContain(value.id);
    const current = await vocabularyAtSequence(db, projectId, committed.committedSequence);
    expect(current.resourceTypes.map(r => r.id)).toContain(resource.id); expect(current.tags.map(r => r.id)).toContain(tag.id); expect(current.dimensionValues.map(r => r.id)).toContain(value.id);
    const exported = (await new ProjectExportService(db).export(projectId)).document;
    expect((await service.preview(projectId, { content: JSON.stringify(exported) })).errors).toEqual([]);
    expect(await db.select().from(t.scopeItemRevisionResourceAssignments).where(eq(t.scopeItemRevisionResourceAssignments.resourceTypeId, resource.id))).toHaveLength(0);
    await new EditingService(db).execute(projectId, { action: "vocabulary.rename", kind: "RESOURCE_TYPE", id: resource.id, baseRevisionId: null,
      name: "Renamed unused resource", requestId: newUuidV7(), changeSetId }, actor);
    expect((await service.preview(projectId, { content: JSON.stringify(exported) })).errors).toContainEqual(expect.objectContaining({ rule: "E28" }));
  });
  it.each(["vocabulary.rename", "vocabulary.retire"] as const)("returns stale preview when %s races between analysis and the project lock", async action => {
    const d = file(); wp(d).title = "File X"; const input = await command(d), analyze = service.analyze.bind(service);
    const spy = vi.spyOn(service, "analyze").mockImplementationOnce(async (...args) => { const result = await analyze(...args); await vocabularyEdit("TAG", action); return result; });
    try { await expect(service.commit(input)).rejects.toMatchObject({ code: "REFRESH_PREVIEW_STALE", httpStatus: 409 }); }
    finally { spy.mockRestore(); }
    expect(await db.select().from(t.changeSets).where(eq(t.changeSets.code, "REFRESH"))).toHaveLength(0);
  });
  it("reads the base projection exactly after later revisioned mutations", async () => {
    const metadata = { exportedAt: original.source!.exportedAt!, applicationRevision: original.source!.applicationRevision ?? undefined }, current = mapProjectExport(await db.transaction(tx => readProjectExportSnapshot(tx, projectId)), metadata);
    expect(JSON.stringify(current)).toBe(JSON.stringify(original)); await localEdit();
    const base = mapProjectExport(await db.transaction(tx => readProjectExportSnapshot(tx, projectId, 2)), metadata);
    expect(JSON.stringify(base)).toBe(JSON.stringify(original));
  });
  it("preview writes no row in any table, including users", async () => {
    const before = await counts(), body = JSON.stringify({ content: JSON.stringify(file()) });
    const response = await handleProjectRefresh(() => db, new Request(`http://localhost/api/projects/${projectId}/refresh/preview`, { method: "POST", headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)), "X-ScopeSigma-Actor-Key": newUuidV7(), "X-ScopeSigma-Actor-Name": "Preview%20only" }, body }), projectId, "preview");
    expect(response.status).toBe(200); expect(await counts()).toEqual(before);
  });
  it("commits rename, move, tags, resources, estimates, phases and retirements atomically", async () => {
    const baselines = new BaselineService(db), beforeBaseline = await baselines.createBaseline({ projectId, actor, name: "Before full refresh" });
    const d = file(), x = rawNode(d, "X") as TransferWorkPackage, h = rawNode(d, "H") as TransferGroup, g = rawNode(d, "G") as TransferGroup;
    const oldY = wp(original, "Y"), oldYId = oldY.ref.slice(2), [priorEstimate] = await db.select().from(t.estimates).where(eq(t.estimates.scopeItemId, oldYId));
    const [priorRevision] = await db.select().from(t.estimateRevisions).where(eq(t.estimateRevisions.id, priorEstimate!.currentRevisionId));
    const priorAllocations = await db.select().from(t.phaseAllocations).where(eq(t.phaseAllocations.estimateRevisionId, priorRevision!.id));
    x.title = "Renamed X"; x.tags = d.tags; x.resources = [{ resourceType: "SW", phase: d.phases![0]!.ref, percent: "20" }]; h.children = []; g.children = [x];
    x.estimate!.inputs = { directEffortHours: "20", commercialMode: "FIXED", commercialBufferRate: "0" }; delete x.estimate!.calculatorVersion; delete x.estimate!.calculated; x.estimate!.phaseAllocation = { mode: "PERCENT", rows: [{ phase: d.phases![0]!.ref, value: "100" }] };
    d.phases![0]!.name = "Revised phase"; d.resourceTypes!.push({ key: "PLC", name: "PLC" });
    const newItem: TransferWorkPackage = { ...structuredClone(x), ref: "new-work", title: "Added work" }; g.children.push(newItem);
    const beforePointers = new Map((await db.select().from(t.scopeItems).where(eq(t.scopeItems.projectId, projectId))).map(row => [row.id, row.currentRevisionId]));
    const input = await command(d), p = await service.preview(projectId, { content: input.content }); expect(p.errors).toEqual([]);
    const r = await service.commit(input); expect(r.committedSequence).toBe(3);
    const changes = await db.select().from(t.changeSets).where(eq(t.changeSets.code, "REFRESH")); expect(changes).toHaveLength(1); expect(changes[0]!.closedAt).toEqual(changes[0]!.createdAt); expect(changes[0]!.closedAt).toBeInstanceOf(Date); expect(changes[0]).toMatchObject({ sourceType: "MANUAL", sourceReference: `project-transfer:sha256:${input.sha256}` });
    const events = await db.select().from(t.auditEvents).where(eq(t.auditEvents.eventType, "PROJECT_REFRESHED")); expect(events).toHaveLength(1); expect(await db.select().from(t.auditEvents).where(and(eq(t.auditEvents.projectId, projectId), eq(t.auditEvents.projectSequence, r.committedSequence)))).toHaveLength(2); expect(events[0]!.summaryJson).toMatchObject({ source: d.source, counts: p.counts, baseSequence: 2, observedSequence: 2 });
    const [receipt] = await db.select().from(t.projectMutationRequests).where(eq(t.projectMutationRequests.requestId, input.requestId)); expect(receipt).toMatchObject({ commandType: "REFRESH_PROJECT", committedSequence: 3 }); expect(receipt!.requestPayloadJson).not.toHaveProperty("content");
    const writtenScope = await db.select().from(t.scopeItemRevisions).where(and(eq(t.scopeItemRevisions.projectId, projectId), eq(t.scopeItemRevisions.projectSequence, 3)));
    const added = writtenScope.find(row => row.title === "Added work")!;
    const changedIds = new Set([x.ref.slice(2), oldYId, added.scopeItemId]);
    expect(p.counts.scopeRevisions).toBe(3);
    expect(writtenScope.map(row => row.scopeItemId).sort()).toEqual([...changedIds].sort());
    for (const row of await db.select().from(t.scopeItems).where(eq(t.scopeItems.projectId, projectId))) {
      if (beforePointers.has(row.id)) expect(row.currentRevisionId === beforePointers.get(row.id)).toBe(!changedIds.has(row.id));
    }
    const [retired] = await db.select().from(t.estimates).where(eq(t.estimates.id, priorEstimate!.id)); expect(retired!.lifecycleState).toBe("RETIRED");
    const [retiredRevision] = await db.select().from(t.estimateRevisions).where(eq(t.estimateRevisions.id, retired!.currentRevisionId)); expect(retiredRevision).toMatchObject({ ...priorRevision, id: retired!.currentRevisionId, revisionNumber: 2, projectSequence: 3, lifecycleState: "RETIRED", retiredReason: "SCOPE_REMOVED", changeSetId: r.changeSetId, createdAt: expect.any(Date) });
    const allocations = await db.select().from(t.phaseAllocations).where(eq(t.phaseAllocations.estimateRevisionId, retired!.currentRevisionId)); expect(allocations.map(({ id, estimateRevisionId, ...a }) => { void id; void estimateRevisionId; return a; })).toEqual(priorAllocations.map(({ id, estimateRevisionId, ...a }) => { void id; void estimateRevisionId; return a; }));
    expect((await new BaselineService(db).preflight(projectId)).issues).toEqual([]);
    const afterBaseline = await baselines.createBaseline({ projectId, actor, name: "After full refresh" });
    const delta = await new BaselineQueries(db).compare(projectId, beforeBaseline.baselineId, afterBaseline.baselineId);
    expect(delta.reconciled).toBe(true); expect(delta.totalA).toBe(p.totals.before.expectedEffortHours); expect(delta.totalB).toBe(p.totals.after.expectedEffortHours);
    const mapping: Record<string, string> = { ADDED: "ADDED", RETIRED: "REMOVED", MOVED: "MOVED", RENAMED: "RENAMED", RENUMBERED: "RENUMBERED", MODIFIED: "MODIFIED", TAGS: "MODIFIED", DIMENSIONS: "MODIFIED", RESOURCES: "MODIFIED", RESORTED: "MODIFIED", ESTIMATE_ADDED: "MODIFIED", RE_ESTIMATED: "MODIFIED", RECALCULATED: "MODIFIED" };
    for (const change of p.changes.filter(c => c.kind === "scope")) {
      const row = change.labels.includes("ADDED") ? delta.items.find(i => i.after?.title === change.title) : delta.items.find(i => i.scopeItemId === change.ref.slice(2));
      if (change.labels.includes("ADDED")) expect(row!.classifications).toEqual(["ADDED"]);
      else if (change.labels.includes("RETIRED")) expect(row!.classifications).toEqual(["REMOVED"]);
      else for (const label of change.labels) expect(row!.classifications).toContain(mapping[label]);
    }
    const historical = mapProjectExport(await db.transaction(tx => readProjectExportSnapshot(tx, projectId, 2)), { exportedAt: original.source!.exportedAt!, applicationRevision: original.source!.applicationRevision ?? undefined });
    historical.resourceTypes = original.resourceTypes; // Vocabulary is current by design; revisioned state stays exact.
    expect(JSON.stringify(historical)).toBe(JSON.stringify(original));
    const exported = (await new ProjectExportService(db).export(projectId)).document;
    expect([...scopeMap(exported).values()].map(r => r.data.title)).toEqual(expect.arrayContaining(["Renamed X", "Added work"])); expect([...scopeMap(exported).keys()]).not.toContain(oldY.ref);
  });
  it("records one phase revision in History when Refresh from file changes its schedule", async () => {
    const document = file();
    const phase = document.phases![0]!;
    Object.assign(phase, { startDate: "2027-03-03", finishDate: "2027-03-10", workingDurationMinutes: "9000",
      endsWithMilestone: true, milestoneLabel: "Design ready" });
    await service.commit(await command(document));

    const refresh = (await projectHistory(db, localAccess, projectId)).entries[0];
    expect(refresh).toMatchObject({ code: "REFRESH" });
    if (refresh?.type !== "CHANGE_SET") throw new Error("Refresh Change Set missing from History.");
    const { events } = await changeSetEvents(db, localAccess, projectId, refresh.changeSetId);
    const revisions = events.filter(event => event.type === "PHASE_REVISED");
    expect(revisions).toHaveLength(1);
    expect(revisions[0]).toMatchObject({ title: phase.name, actor: { id: actor.userId }, phaseChanges: [
      { field: "startDate", before: null, after: "2027-03-03" },
      { field: "finishDate", before: null, after: "2027-03-10" },
      { field: "durationDays", before: null, after: 6 },
      { field: "endsWithMilestone", before: false, after: true },
      { field: "milestoneLabel", before: null, after: "Design ready" },
      { field: "workingDurationMinutes", before: "9600.000000", after: "9000.000000" },
    ] });
  });

  it.each(["insertion", "reorder"])("persists local-only phase keys after file %s", async scenario => {
    const planning = new PlanningService(db), [a, b] = original.phases!;
    if (scenario === "insertion") {
      const [stable] = await db.select().from(t.phases).where(eq(t.phases.id, b!.ref.slice(2)));
      await planning.revisePhase({ projectId, requestId: newUuidV7(), actor, changeSetId, phaseId: stable!.id, baseRevisionId: stable!.currentRevisionId, patch: { sortOrder: 2 } });
    }
    const n = await planning.createPhase({ projectId, requestId: newUuidV7(), actor, changeSetId, parentPhaseId: null, name: "Local N", sortOrder: scenario === "insertion" ? 1 : 2, startDate: null, finishDate: null, workingDurationMinutes: null });
    const before = new Map((await db.select().from(t.phases).where(eq(t.phases.projectId, projectId))).map(row => [row.id, row.currentRevisionId]));
    const d = file(); d.phases = scenario === "insertion" ? [a!, { ref: "new-phase-x", name: "File X" }, b!] : [b!, a!];
    const input = await command(d), preview = await service.preview(projectId, { content: input.content }); expect(preview.errors).toEqual([]);
    const expectedRefs = scenario === "insertion" ? [b!.ref, `p-${n.entityId}`, "new-phase-x"] : [a!.ref, b!.ref, `p-${n.entityId}`];
    expect(preview.changes.filter(c => c.kind === "phase").map(c => c.ref).sort()).toEqual(expectedRefs.sort());
    const committed = await service.commit(input);
    const { rows } = await admin.query("select p.id,p.current_revision_id,r.name,r.sort_order from phases p join phase_revisions r on r.id=p.current_revision_id where p.project_id=$1 order by r.sort_order,p.id", [projectId]);
    expect(rows.map(row => [row.name, row.sort_order])).toEqual(scenario === "insertion" ? [[a!.name, 0], ["File X", 1], ["Local N", 2], [b!.name, 3]] : [[b!.name, 0], ["Local N", 1], [a!.name, 2]]);
    const changedIds = scenario === "insertion" ? [b!.ref.slice(2), n.entityId, rows.find(row => row.name === "File X")!.id] : [a!.ref.slice(2), b!.ref.slice(2), n.entityId];
    const revisions = await db.select().from(t.phaseRevisions).where(and(eq(t.phaseRevisions.projectId, projectId), eq(t.phaseRevisions.projectSequence, committed.committedSequence)));
    expect(revisions.map(row => row.phaseId).sort()).toEqual(changedIds.sort());
    for (const row of rows) if (before.has(row.id)) expect(row.current_revision_id === before.get(row.id)).toBe(!changedIds.includes(row.id));
  });
  it.each(["FILE", "LOCAL"] as const)("protects local changes and resolves conflicts with %s", async choice => {
    const d = file(), x = rawNode(d, "X"); x.title = "File X"; await localEdit(); await localEdit("Y", { description: "Local only" });
    const p = await service.preview(projectId, { content: JSON.stringify(d) }), id = `C:scope:${x.ref}:title`; expect(p.conflicts.map(c => c.id)).toContain(id); expect(p.keptLocalChanges).toContainEqual(expect.objectContaining({ unit: "description" }));
    const filePreview = await service.preview(projectId, { content: JSON.stringify(d), resolutions: { [id]: "FILE" } }), localPreview = await service.preview(projectId, { content: JSON.stringify(d), resolutions: { [id]: "LOCAL" } });
    expect(filePreview.fingerprint).not.toBe(localPreview.fingerprint);
    const ignored = await service.preview(projectId, { content: JSON.stringify(d), resolutions: { unknown: "FILE" } }); expect(ignored.fingerprint).toBe(p.fingerprint);
    const input = await command(d, { [id]: choice });
    if (choice === "LOCAL") { await expect(service.commit(input)).rejects.toMatchObject({ code: "REFRESH_NO_CHANGES" }); return; }
    await service.commit(input); const out = (await new ProjectExportService(db).export(projectId)).document; expect(rawNode(out, "File X")).toBeDefined(); expect(rawNode(out, "Y").description).toBe("Local only");
  });
  it("binds bytes, fingerprint, sequence and exact acknowledgements", async () => {
    const d = file(); rawNode(d, "X").title = "File X"; const input = await command(d);
    for (const patch of [{ sha256: "0".repeat(64) }, { fingerprint: "0".repeat(64) }, { observedSequence: 0 }]) await expect(service.commit({ ...input, ...patch })).rejects.toMatchObject({ code: "REFRESH_PREVIEW_STALE", httpStatus: 409 });
    await expect(service.commit({ ...input, acknowledgedWarningIds: [] })).rejects.toMatchObject({ code: "REFRESH_WARNINGS_CHANGED" });
    await localEdit(); await expect(service.commit(input)).rejects.toMatchObject({ code: "REFRESH_PREVIEW_STALE" });
  });
  it("requires every conflict and rejects unknown resolution ids", async () => {
    const d = file(); rawNode(d, "X").title = "File X"; await localEdit();
    const missing = await command(d); await expect(service.commit(missing)).rejects.toMatchObject({ code: "REFRESH_RESOLUTIONS_CHANGED" });
    const resolved = await command(d, { [`C:scope:${wp(original).ref}:title`]: "FILE" }); await expect(service.commit({ ...resolved, resolutions: { ...resolved.resolutions, unknown: "FILE" } })).rejects.toMatchObject({ code: "REFRESH_RESOLUTIONS_CHANGED" });
  });
  it("returns noChanges for unchanged current and older exports, and blocks applying a file twice", async () => {
    const input = await command(); await expect(service.commit(input)).rejects.toMatchObject({ code: "REFRESH_NO_CHANGES", httpStatus: 422 });
    await localEdit(); const p = await service.preview(projectId, { content: JSON.stringify(original) }); expect(p.noChanges).toBe(true); expect(p.errors).toEqual([]); expect(p.warnings.map(w => w.id)).toEqual(["W13:/source"]);
    const d = file(); rawNode(d, "Y").title = "File Y"; await service.commit(await command(d)); const again = await service.preview(projectId, { content: JSON.stringify(d) }); expect(again.errors.map(e => e.rule)).toContain("E27");
  });
  it("replays before analysis after a lost response and rejects changed payloads", async () => {
    const d = file(); rawNode(d, "X").title = "File X"; const input = await command(d), first = await service.commit(input);
    const spy = vi.spyOn(service, "analyze").mockRejectedValue(new Error("Replay must not analyze"));
    try { expect(await service.commit(input)).toEqual({ ...first, replayed: true }); expect(spy).not.toHaveBeenCalled(); }
    finally { spy.mockRestore(); }
    await expect(service.commit({ ...input, content: input.content + " " })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED" });
    await expect(service.commit({ ...input, changeSet: { ...input.changeSet, internalReason: "Changed" } })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED" });
  });
  it("rolls back every row after an injected write failure", async () => {
    const d = file(); rawNode(d, "X").title = "File X"; d.resourceTypes!.push({ key: "PLC", name: "PLC" }); const input = await command(d), before = await counts();
    const broken = new Proxy(db, { get(target, p, r) { if (p !== "transaction") return Reflect.get(target, p, r); return (action: (tx: ScopeSigmaTransaction) => Promise<unknown>, options: Parameters<ScopeSigmaDatabase["transaction"]>[1]) => target.transaction(tx => action(new Proxy(tx, { get(inner, key, receiver) { if (key === "insert") return (table: unknown) => { if (table === t.auditEvents) throw new Error("Injected after all entity writes"); return inner.insert(table as typeof t.projects); }; return Reflect.get(inner, key, receiver); } })), options); } });
    await expect(new ProjectRefreshService(broken).commit(input)).rejects.toThrow("Injected"); expect(await counts()).toEqual(before);
  });
  it("can capture and compare baselines after refresh with exact reconciliation", async () => {
    const baseline = new BaselineService(db), a = await baseline.createBaseline({ projectId, actor, name: "Before" }), d = file();
    const x = rawNode(d, "X") as TransferWorkPackage; x.title = "File X"; x.estimate!.inputs = { directEffortHours: "20", commercialMode: "FIXED", commercialBufferRate: "0" }; delete x.estimate!.calculated; delete x.estimate!.calculatorVersion; x.estimate!.phaseAllocation = { mode: "PERCENT", rows: [{ phase: d.phases![0]!.ref, value: "100" }] };
    const p = await service.preview(projectId, { content: JSON.stringify(d) }); expect(p.errors).toEqual([]); await service.commit(await command(d)); expect((await baseline.preflight(projectId)).issues).toEqual([]); const b = await baseline.createBaseline({ projectId, actor, name: "After" });
    const comparison = await new BaselineQueries(db).compare(projectId, a.baselineId, b.baselineId); expect(comparison.reconciled).toBe(true); expect(comparison.totalA).toBe(p.totals.before.expectedEffortHours); expect(comparison.totalB).toBe(p.totals.after.expectedEffortHours); expect(comparison.delta).toBe(comparison.ledgerTotal);
  });
  it("preserves unchanged pins, uses post-refresh pins for changed rows, and copies retirement evidence", async () => {
    const d = file(), x = rawNode(d, "X") as TransferWorkPackage, oldPhasePins = await db.select().from(t.phases), oldPins = new Map(oldPhasePins.map(p => [p.id, p.currentRevisionId]));
    d.phases!.forEach(p => { p.name += " revised"; });
    x.title = "Pinned X"; x.resources![1]!.percent = "40";
    x.estimate = { model: "direct_hours", inputs: { directEffortHours: "15", commercialMode: "FIXED", commercialBufferRate: "0" }, phaseAllocation: { mode: "HOURS", rows: [{ phase: d.phases![0]!.ref, value: "5" }, { phase: d.phases![1]!.ref, value: "10" }] } };
    (rawNode(d, "G") as TransferGroup).children = [];
    const yId = wp(original, "Y").ref.slice(2), [y] = await db.select().from(t.estimates).where(eq(t.estimates.scopeItemId, yId));
    const priorComponents = await db.select().from(t.estimateComponents).where(eq(t.estimateComponents.estimateRevisionId, y!.currentRevisionId));
    const priorLookups = await db.select().from(t.estimateRevisionLookupVersions).where(eq(t.estimateRevisionLookupVersions.estimateRevisionId, y!.currentRevisionId)); expect(priorLookups).toHaveLength(2);
    await service.commit(await command(d));
    const phases = await db.select().from(t.phases), pins = new Map(phases.map(p => [p.id, p.currentRevisionId]));
    const [stableX] = await db.select().from(t.scopeItems).where(eq(t.scopeItems.id, x.ref.slice(2)));
    const resources = await db.select().from(t.scopeItemRevisionResourceAssignments).where(eq(t.scopeItemRevisionResourceAssignments.scopeItemRevisionId, stableX!.currentRevisionId));
    const phaseA = d.phases![0]!.ref.slice(2), phaseB = d.phases![1]!.ref.slice(2);
    expect(resources.find(r => r.phaseId === phaseA)!.phaseRevisionId).toBe(oldPins.get(phaseA)); expect(resources.find(r => r.phaseId === phaseB)!.phaseRevisionId).toBe(pins.get(phaseB));
    const [estimate] = await db.select().from(t.estimates).where(eq(t.estimates.scopeItemId, x.ref.slice(2)));
    const allocations = await db.select().from(t.phaseAllocations).where(eq(t.phaseAllocations.estimateRevisionId, estimate!.currentRevisionId));
    expect(allocations.find(a => a.phaseId === phaseA)!.phaseRevisionId).toBe(oldPins.get(phaseA)); expect(allocations.find(a => a.phaseId === phaseB)!.phaseRevisionId).toBe(pins.get(phaseB));
    const [retiredY] = await db.select().from(t.estimates).where(eq(t.estimates.id, y!.id));
    const components = await db.select().from(t.estimateComponents).where(eq(t.estimateComponents.estimateRevisionId, retiredY!.currentRevisionId));
    const lookups = await db.select().from(t.estimateRevisionLookupVersions).where(eq(t.estimateRevisionLookupVersions.estimateRevisionId, retiredY!.currentRevisionId));
    expect(components.sort((a, b) => a.sortOrder - b.sortOrder).map(({ id, estimateRevisionId, ...c }) => { void id; void estimateRevisionId; return c; })).toEqual(priorComponents.sort((a, b) => a.sortOrder - b.sortOrder).map(({ id, estimateRevisionId, ...c }) => { void id; void estimateRevisionId; return c; }));
    expect(lookups.map(l => l.lookupSetVersionId).sort()).toEqual(priorLookups.map(l => l.lookupSetVersionId).sort());
  });
  it("checks conditional pointer row counts and rolls the entire refresh back", async () => {
    const d = file(); rawNode(d, "X").title = "File X";
    const originalAnalyze = service.analyze.bind(service), spy = vi.spyOn(service, "analyze").mockImplementation(async (...args) => { const p = await originalAnalyze(...args); p.plan.scope[0]!.baseRevisionId = "0192abcd-12ab-7cde-8123-000000000999"; return p; });
    try { const input = await command(d), before = await counts(); await expect(service.commit(input)).rejects.toMatchObject({ code: "STALE_REVISION", httpStatus: 409 }); expect(await counts()).toEqual(before); }
    finally { spy.mockRestore(); }
  });
  it("normalizes bulk governed resolutions on commit and replay", async () => {
    const d = file(), h = rawNode(d, "H") as TransferGroup, k = rawNode(d, "K") as TransferGroup, x = h.children!.pop()!;
    k.children = [x]; d.scope!.children = d.scope!.children!.filter(n => n.title !== "G");
    const g = rawNode(original, "G"); await localEdit("X", { parentScopeItemId: g.ref.slice(2) });
    const unresolved = await service.preview(projectId, { content: JSON.stringify(d) }); expect(unresolved.conflicts).toHaveLength(2);
    const all = Object.fromEntries(unresolved.conflicts.map(c => [c.id, "FILE" as const]));
    const input = { ...await command(d, all), resolutions: all }, first = await service.commit(input); expect(first.replayed).toBe(false); expect((await service.commit(input)).replayed).toBe(true);
    const resolved = Object.fromEntries(Object.entries(all).filter(([id]) => id.endsWith(":existence"))); expect((await service.commit({ ...input, resolutions: resolved })).changeSetId).toBe(first.changeSetId);
  });
  it("round-trips an AI-style file edit through refresh and export", async () => {
    const d = file(), h = rawNode(d, "H") as TransferGroup, g = rawNode(d, "G") as TransferGroup, x = h.children!.pop()! as TransferWorkPackage;
    g.children = [x, { ...structuredClone(x), ref: "new-work", title: "Added" }]; x.title = "Updated";
    x.estimate = { model: "direct_hours", inputs: { directEffortHours: "20", commercialMode: "FIXED", commercialBufferRate: "0" }, phaseAllocation: { mode: "PERCENT", rows: [{ phase: d.phases![0]!.ref, value: "100" }] } };
    await service.commit(await command(d)); const out = (await new ProjectExportService(db).export(projectId)).document;
    expect([...scopeMap(out).values()].map(r => [r.data.title, r.parent])).toEqual([...scopeMap(d).values()].map(r => [r.data.title, r.parent]));
    const added = rawNode(out, "Added"); expect(added.ref).toMatch(/^s-[a-f0-9-]{36}$/); expect(wp(out, "Updated").estimate!.phaseAllocation).toEqual({ mode: "HOURS", rows: [{ phase: d.phases![0]!.ref, value: "20" }] });
  });

  it("creates a replacement with current pins after the prior estimate retired", async () => {
    const d = file(), x = rawNode(d, "X") as TransferWorkPackage;
    const [old] = await db.select().from(t.estimates).where(eq(t.estimates.scopeItemId, x.ref.slice(2)));
    await new PlanningService(db).retireEstimate({ projectId, requestId: newUuidV7(), actor, changeSetId, estimateId: old!.id, baseRevisionId: old!.currentRevisionId, retiredReason: "REPLACED" });
    d.phases!.forEach(p => { p.name += " refreshed"; });
    if (x.estimate!.model === "direct_hours") x.estimate!.inputs.commercialBufferRate = "0.1";
    const id = `C:scope:${x.ref}:estimate`, p = await service.preview(projectId, { content: JSON.stringify(d) }); expect(p.conflicts.map(c => c.id)).toContain(id);
    await service.commit(await command(d, { [id]: "FILE" }));
    const owners = await db.select().from(t.estimates).where(eq(t.estimates.scopeItemId, x.ref.slice(2))), active = owners.find(e => e.lifecycleState === "ACTIVE")!;
    expect(owners).toHaveLength(2); expect(active.id).not.toBe(old!.id);
    const phases = new Map((await db.select().from(t.phases)).map(p => [p.id, p.currentRevisionId]));
    const allocations = await db.select().from(t.phaseAllocations).where(eq(t.phaseAllocations.estimateRevisionId, active.currentRevisionId));
    for (const a of allocations) expect(a.phaseRevisionId).toBe(phases.get(a.phaseId));
    expect((await new BaselineService(db).preflight(projectId)).issues).toEqual([]);
  });

});

describe.sequential("refresh refuses before global definition bootstrap", () => {
  let pool: Pool, database: ScopeSigmaDatabase, service: ProjectRefreshService, projectId: string, actorKey: string;
  let actor: { userId: string; assurance: "LOCAL_UNVERIFIED" };
  beforeAll(() => {
    pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: TEST_FIXTURE_POOL_MAX });
    database = drizzle({ client: pool, schema: t });
    service = new ProjectRefreshService(database);
  });
  afterAll(async () => { await pool.end(); });
  beforeEach(async () => {
    await pool.query("truncate users,calculation_model_families,lookup_sets restart identity cascade");
    actorKey = newUuidV7();
    actor = { ...await new ProjectService(database).ensureLocalUser({ externalKey: `browser:${actorKey}`, name: "Refused refresher" }), assurance: "LOCAL_UNVERIFIED" };
    const result = await new ProjectService(database).createProject({ requestId: newUuidV7(), actor, code: "EMPTY", name: "No calculator definitions" });
    projectId = result.projectId;
    // Project creation now provisions the built-ins (D-130). Remove them again (owner-only
    // fixture reset; no estimate references them) so a refused refresh that bootstrapped
    // definitions would change the counts, as on a pre-fix empty project.
    await pool.query("truncate calculation_model_families, lookup_sets cascade");
  });
  async function allCounts() {
    const { rows } = await pool.query<{ tablename: string }>("select tablename from pg_tables where schemaname='public' order by tablename");
    return Promise.all(rows.map(async r => [r.tablename, (await pool.query(`select count(*)::int as n from "${r.tablename.replaceAll('"', '""')}"`)).rows[0].n]));
  }
  it.each([
    ["unknown project", "NOT_FOUND", 404],
    ["stale fingerprint", "REFRESH_PREVIEW_STALE", 409],
    ["wrong warnings", "REFRESH_WARNINGS_CHANGED", 409],
    ["invalid file", "VALIDATION_FAILED", 422],
    ["no changes", "REFRESH_NO_CHANGES", 422],
  ] as const)("HTTP NEW request with %s leaves all table counts unchanged", async (kind, code, status) => {
    // A fresh actor is resolved before the snapshot, preserving ADR-044's shared
    // HTTP actor semantics. No calculator definitions exist to mask bootstrap.
    const original = (await new ProjectExportService(database).export(projectId)).document;
    const content = kind === "invalid file" ? "invalid JSON" : JSON.stringify(original);
    const preview = await service.preview(projectId, { content });
    const body = JSON.stringify({ requestId: newUuidV7(), content, sha256: preview.sha256,
      fingerprint: kind === "stale fingerprint" ? "0".repeat(64) : preview.fingerprint,
      observedSequence: preview.observedSequence, resolutions: preview.resolutions,
      acknowledgedWarningIds: kind === "wrong warnings" ? ["W-extra"] : preview.warnings.map(w => w.id),
      changeSet: { reasonCode: "OTHER", internalReason: "Refused refresh" } });
    const before = await allCounts();
    expect(before).toContainEqual(["calculation_model_families", 0]);
    const target = kind === "unknown project" ? newUuidV7() : projectId;
    const response = await handleProjectRefresh(() => database, new Request(`http://localhost/api/projects/${target}/refresh/commit`, { method: "POST", headers: {
      "content-type": "application/json", "content-length": String(Buffer.byteLength(body)),
      "X-ScopeSigma-Actor-Key": actorKey, "X-ScopeSigma-Actor-Name": "Refused%20refresher",
    }, body }), target, "commit");
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ error: { code } });
    expect(await allCounts()).toEqual(before);
  });
});
