import type { Actor } from "@/application/project-command-schemas";
import { configuredArtifactDifferences } from "./configured-calculator-artifact";
import alternateInputSchemas from "@/domain/calculators/versions/260722-v2/published-input-schemas.zod-4.6.6.json" with { type: "json" };
import { isDeepStrictEqual } from "node:util";
import { and, eq, sql } from "drizzle-orm";

import { ValidationError } from "@/application/errors";
import { projectLockTimeoutSql, type ProjectLockOptions } from "@/application/project-lock-timeout";
import type { ScopeSigmaDatabase, ScopeSigmaTransaction } from "@/db/client";
import { calculationModelFamilies, calculationModelVersions, lookupEntries, lookupSets, lookupSetVersions } from "@/db/schema";
import { managedLookups, managedModels, type ManagedModelKey } from "@/domain/calculators/registry";
import { newUuidV7 } from "@/shared/uuid";

type DefinitionReader = Pick<ScopeSigmaDatabase, "select">;

// Shared by write admission and historical verification. Historical status is
// checked separately: retirement does not invalidate a published artifact.
export function managedModelArtifactDifferences(key: ManagedModelKey, model: {
  implementationReference: string; inputSchemaJson: unknown; componentManifestJson: unknown; roundingManifestJson: unknown;
}): string[] {
  const definition = managedModels[key];
  return [
    ["implementation_reference", model.implementationReference === definition.implementationReference],
    ["input_schema_json", isDeepStrictEqual(model.inputSchemaJson, definition.inputSchemaJson) || ((key === "legacy_psp" || key === "direct_hours") && isDeepStrictEqual(model.inputSchemaJson, alternateInputSchemas[key]))],
    ["component_manifest_json", isDeepStrictEqual(model.componentManifestJson, definition.componentManifestJson)],
    ["rounding_manifest_json", isDeepStrictEqual(model.roundingManifestJson, definition.roundingManifestJson)],
  ].filter(([, matches]) => !matches).map(([path]) => String(path));
}

export async function requireManagedModel(reader: DefinitionReader, modelVersionId: string, expectedKey?: ManagedModelKey) {
  const [model] = await reader.select({ familyKey: calculationModelFamilies.key, model: calculationModelVersions })
    .from(calculationModelVersions).innerJoin(calculationModelFamilies, eq(calculationModelFamilies.id, calculationModelVersions.familyId))
    .where(eq(calculationModelVersions.id, modelVersionId));
  if (model?.model.configuredDefinitionJson) {
    if (expectedKey || model.model.status !== "PUBLISHED" || configuredArtifactDifferences(model.familyKey, model.model).length) {
      throw new ValidationError("Published configured calculator does not match its validated immutable artifact.", { modelVersionId });
    }
    return { key: model.familyKey, definition: model.model.configuredDefinitionJson, model: model.model };
  }
  const key = model?.familyKey as ManagedModelKey;
  const definition = managedModels[key];
  if (!model || !definition || (expectedKey && key !== expectedKey) || model.model.status !== "PUBLISHED"
    || model.model.version !== definition.version || managedModelArtifactDifferences(key, model.model).length) {
    throw new ValidationError("Published model does not match the maintained calculator artifact.", { modelVersionId, expectedKey });
  }
  return { key, definition, model: model.model };
}

export async function requireManagedLookup(reader: DefinitionReader, versionId: string, expectedKey: keyof typeof managedLookups) {
  const [lookup] = await reader.select({ key: lookupSets.key, version: lookupSetVersions.version, status: lookupSetVersions.status })
    .from(lookupSetVersions).innerJoin(lookupSets, eq(lookupSets.id, lookupSetVersions.lookupSetId))
    .where(eq(lookupSetVersions.id, versionId));
  const definition = managedLookups[expectedKey];
  const entries = await reader.select({
    key: lookupEntries.key, inputJson: lookupEntries.inputJson, outputJson: lookupEntries.outputJson, sortOrder: lookupEntries.sortOrder,
  }).from(lookupEntries).where(eq(lookupEntries.lookupSetVersionId, versionId)).orderBy(lookupEntries.sortOrder);
  if (!lookup || lookup.key !== expectedKey || lookup.version !== definition.version || lookup.status !== "PUBLISHED"
    || !isDeepStrictEqual(entries, definition.entries)) {
    throw new ValidationError("Published lookup contents do not match the executed calculator lookup.", { versionId, expectedKey });
  }
}

/** Shared editor/catalogue admission. The PSP editor requires both maintained lookups. */
export async function managedModelAdmission(reader: DefinitionReader, modelVersionId: string, familyKey: string, lookups: readonly { id: string }[]) {
  try { await requireManagedModel(reader, modelVersionId); }
  catch (error) { if (error instanceof ValidationError) return { maintained: false, offered: false }; throw error; }
  return { maintained: true, offered: familyKey !== "legacy_psp" || lookups.length === 2 };
}

export async function admittedManagedLookups<T extends { id: string; key: string }>(reader: DefinitionReader, rows: T[]): Promise<T[]> {
  const admitted: T[] = [];
  for (const row of rows) {
    if (!Object.hasOwn(managedLookups, row.key)) continue;
    try { await requireManagedLookup(reader, row.id, row.key as keyof typeof managedLookups); admitted.push(row); }
    catch (error) { if (!(error instanceof ValidationError)) throw error; }
  }
  return admitted;
}

async function ensureModel(tx: ScopeSigmaTransaction, key: ManagedModelKey, actor: { userId: string }) {
  const definition = managedModels[key];
  let [family] = await tx.select({ id: calculationModelFamilies.id }).from(calculationModelFamilies).where(eq(calculationModelFamilies.key, key));
  if (!family) {
    [family] = await tx.insert(calculationModelFamilies).values({ id: newUuidV7(), key, name: definition.name }).returning({ id: calculationModelFamilies.id });
  }
  const [existing] = await tx.select({ id: calculationModelVersions.id }).from(calculationModelVersions)
    .where(and(eq(calculationModelVersions.familyId, family!.id), eq(calculationModelVersions.version, definition.version)));
  const id = existing?.id ?? newUuidV7();
  if (!existing) {
    await tx.insert(calculationModelVersions).values({
      id, familyId: family!.id, version: definition.version,
      roundingManifestJson: definition.roundingManifestJson,
      implementationReference: definition.implementationReference,
      inputSchemaJson: definition.inputSchemaJson as Record<string, unknown>,
      componentManifestJson: {
        components: definition.componentManifestJson.components.map(row => ({ ...row })),
        allocationTargets: definition.componentManifestJson.allocationTargets.map(row => ({ ...row })),
      },
      status: "PUBLISHED", publishedBy: actor.userId, publishedAt: new Date(),
    });
  }
  await requireManagedModel(tx, id, key);
  return id;
}

async function ensureLookup(tx: ScopeSigmaTransaction, key: keyof typeof managedLookups, actor: { userId: string }) {
  const definition = managedLookups[key];
  let [set] = await tx.select({ id: lookupSets.id }).from(lookupSets).where(eq(lookupSets.key, key));
  if (!set) [set] = await tx.insert(lookupSets).values({ id: newUuidV7(), key, name: definition.name }).returning({ id: lookupSets.id });
  const [existing] = await tx.select({ id: lookupSetVersions.id }).from(lookupSetVersions)
    .where(and(eq(lookupSetVersions.lookupSetId, set!.id), eq(lookupSetVersions.version, definition.version)));
  const id = existing?.id ?? newUuidV7();
  if (!existing) {
    await tx.insert(lookupSetVersions).values({ id, lookupSetId: set!.id, version: definition.version, status: "DRAFT" });
    await tx.insert(lookupEntries).values(definition.entries.map(row => ({ id: newUuidV7(), lookupSetVersionId: id, ...row })));
    await tx.update(lookupSetVersions).set({ status: "PUBLISHED", publishedBy: actor.userId, publishedAt: new Date() }).where(eq(lookupSetVersions.id, id));
  }
  await requireManagedLookup(tx, id, key);
  return id;
}

// A global definition bootstrap, not a project mutation. All projects reuse these
// exact immutable artifacts. The bounded advisory lock serializes bootstrap retries.
function bootstrapDefinitions<T>(database: ScopeSigmaDatabase, options: ProjectLockOptions | undefined, ensure: (tx: ScopeSigmaTransaction) => Promise<T>) {
  return database.transaction(async tx => {
    await tx.execute(projectLockTimeoutSql(options?.lockTimeoutMs));
    await tx.execute(sql.raw("select pg_advisory_xact_lock(hashtext('scopesigma/managed-calculators'))"));
    return ensure(tx);
  }, { isolationLevel: "read committed" });
}

/** Built-in calculators without lookups, provisioned lazily for projects created before they shipped. */
export const lazyBuiltInModelKeys = ["pert", "service", "admin_duration"] as const satisfies readonly ManagedModelKey[];

export function ensureBuiltInDefinitions(database: ScopeSigmaDatabase, actor: Actor, options?: ProjectLockOptions) {
  return bootstrapDefinitions(database, options, async tx => {
    for (const key of lazyBuiltInModelKeys) await ensureModel(tx, key, actor);
  });
}

export function createApprovedLegacyDefinitions(database: ScopeSigmaDatabase, actor: Actor, options?: ProjectLockOptions) {
  return bootstrapDefinitions(database, options, async tx => ({
    modelVersionIds: {
      legacyPsp: await ensureModel(tx, "legacy_psp", actor),
      directHours: await ensureModel(tx, "direct_hours", actor),
      pert: await ensureModel(tx, "pert", actor),
      service: await ensureModel(tx, "service", actor),
      adminDuration: await ensureModel(tx, "admin_duration", actor),
    },
    lookupVersionIds: {
      baseHours: await ensureLookup(tx, "base-hours", actor),
      planningHours: await ensureLookup(tx, "planning-hours", actor),
    },
  }));
}
