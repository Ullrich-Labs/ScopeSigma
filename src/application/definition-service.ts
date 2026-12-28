import { actorSchema as actor } from "@/application/project-command-schemas";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { metricCategories } from "@/shared/enumerations";

import { ConflictError, NotFoundError, ValidationError } from "@/application/errors";
import type { ScopeSigmaDatabase } from "@/db/client";
import {
  calculationModelFamilies,
  calculationModelVersions,
  lookupEntries,
  lookupSets,
  lookupSetVersions,
  type ComponentManifestJson,
} from "@/db/schema";
import { newUuidV7 } from "@/shared/uuid";

const uuid = z.string().uuid();
const key = z.string().trim().min(1).max(200);
const name = z.string().trim().min(1).max(300);

const jsonObject = z.record(z.string(), z.unknown());
const metricCategory = z.enum(metricCategories);
const componentManifestSchema = z.object({
  components: z.array(
    z.object({
      key: z.string().regex(/^[a-z0-9_]+\/[a-z0-9_]+$/),
      label: name,
      metricCategory,
    }),
  ),
  allocationTargets: z.array(
    z.object({
      key,
      label: name,
      metricCategory,
      policy: z.enum(["NONE", "OPTIONAL", "REQUIRED"]),
    }),
  ),
});

const createModelFamilySchema = z.object({ key, name });
const createModelVersionSchema = z.object({
  familyId: uuid,
  version: key,
  inputSchemaJson: jsonObject,
  componentManifestJson: componentManifestSchema,
  roundingManifestJson: jsonObject,
  implementationReference: z.string().trim().min(1).max(500),
});
const publishSchema = z.object({ versionId: uuid, actor });
const createLookupSetSchema = z.object({ key, name });
const createLookupVersionSchema = z.object({
  lookupSetId: uuid,
  version: key,
  entries: z
    .array(
      z.object({
        key,
        inputJson: jsonObject,
        outputJson: jsonObject,
        sortOrder: z.number().int().nonnegative(),
      }),
    )
    .min(1),
});

function assertManifest(manifest: ComponentManifestJson): void {
  const componentKeys = new Set<string>();
  for (const component of manifest.components) {
    if (componentKeys.has(component.key)) {
      throw new ValidationError("Calculation-model component keys must be unique.", {
        componentKey: component.key,
      });
    }
    componentKeys.add(component.key);
  }

  const targetKeys = new Set<string>();
  for (const target of manifest.allocationTargets) {
    if (targetKeys.has(target.key)) {
      throw new ValidationError("Calculation-model allocation targets must be unique.", {
        allocationTargetKey: target.key,
      });
    }
    targetKeys.add(target.key);
    if (target.metricCategory === "COMMERCIAL_BUFFER" && target.policy !== "NONE") {
      throw new ValidationError("Commercial-buffer phase allocation is not supported in V0.", {
        allocationTargetKey: target.key,
      });
    }
  }
}

export class DefinitionService {
  constructor(readonly database: ScopeSigmaDatabase) {}

  async createModelFamily(input: z.input<typeof createModelFamilySchema>) {
    const parsed = createModelFamilySchema.parse(input);
    const id = newUuidV7();
    await this.database.insert(calculationModelFamilies).values({ id, ...parsed });
    return { familyId: id };
  }

  async createModelVersionDraft(input: z.input<typeof createModelVersionSchema>) {
    const parsed = createModelVersionSchema.parse(input);
    assertManifest(parsed.componentManifestJson);
    const id = newUuidV7();
    await this.database.insert(calculationModelVersions).values({
      id,
      ...parsed,
      status: "DRAFT",
    });
    return { modelVersionId: id };
  }

  async publishModelVersion(input: z.input<typeof publishSchema>) {
    const parsed = publishSchema.parse(input);
    const [version] = await this.database
      .select({ manifest: calculationModelVersions.componentManifestJson })
      .from(calculationModelVersions)
      .where(
        and(
          eq(calculationModelVersions.id, parsed.versionId),
          eq(calculationModelVersions.status, "DRAFT"),
        ),
      );
    if (!version) {
      const [existing] = await this.database
        .select({ id: calculationModelVersions.id })
        .from(calculationModelVersions)
        .where(eq(calculationModelVersions.id, parsed.versionId));
      if (!existing) {
        throw new NotFoundError("Calculation model version was not found.", {
          modelVersionId: parsed.versionId,
        });
      }
      throw new ConflictError("Only a draft calculation model can be published.", {
        modelVersionId: parsed.versionId,
      });
    }
    assertManifest(version.manifest);
    const updated = await this.database
      .update(calculationModelVersions)
      .set({
        status: "PUBLISHED",
        publishedBy: parsed.actor.userId,
        publishedAt: new Date(),
      })
      .where(
        and(
          eq(calculationModelVersions.id, parsed.versionId),
          eq(calculationModelVersions.status, "DRAFT"),
        ),
      )
      .returning({ id: calculationModelVersions.id });
    if (!updated[0]) {
      throw new ConflictError("Calculation model publication raced with another writer.", {
        modelVersionId: parsed.versionId,
      });
    }
    return { modelVersionId: parsed.versionId };
  }

  async createLookupSet(input: z.input<typeof createLookupSetSchema>) {
    const parsed = createLookupSetSchema.parse(input);
    const id = newUuidV7();
    await this.database.insert(lookupSets).values({ id, ...parsed });
    return { lookupSetId: id };
  }

  async createLookupVersionDraft(input: z.input<typeof createLookupVersionSchema>) {
    const parsed = createLookupVersionSchema.parse(input);
    const duplicateKeys = parsed.entries
      .map((entry) => entry.key)
      .filter((entryKey, index, values) => values.indexOf(entryKey) !== index);
    if (duplicateKeys.length > 0) {
      throw new ValidationError("Lookup entry keys must be unique within a version.", {
        duplicateKeys: [...new Set(duplicateKeys)].sort(),
      });
    }

    return this.database.transaction(async (tx) => {
      const versionId = newUuidV7();
      await tx.insert(lookupSetVersions).values({
        id: versionId,
        lookupSetId: parsed.lookupSetId,
        version: parsed.version,
        status: "DRAFT",
      });
      await tx.insert(lookupEntries).values(
        parsed.entries.map((entry) => ({
          id: newUuidV7(),
          lookupSetVersionId: versionId,
          ...entry,
        })),
      );
      return { lookupSetVersionId: versionId };
    });
  }

  async publishLookupVersion(input: z.input<typeof publishSchema>) {
    const parsed = publishSchema.parse(input);
    const [version] = await this.database
      .select({ id: lookupSetVersions.id })
      .from(lookupSetVersions)
      .where(
        and(
          eq(lookupSetVersions.id, parsed.versionId),
          eq(lookupSetVersions.status, "DRAFT"),
        ),
      );
    if (!version) {
      const [existing] = await this.database
        .select({ id: lookupSetVersions.id })
        .from(lookupSetVersions)
        .where(eq(lookupSetVersions.id, parsed.versionId));
      if (!existing) {
        throw new NotFoundError("Lookup version was not found.", {
          lookupSetVersionId: parsed.versionId,
        });
      }
      throw new ConflictError("Only a draft lookup version can be published.", {
        lookupSetVersionId: parsed.versionId,
      });
    }

    const updated = await this.database
      .update(lookupSetVersions)
      .set({
        status: "PUBLISHED",
        publishedBy: parsed.actor.userId,
        publishedAt: new Date(),
      })
      .where(
        and(
          eq(lookupSetVersions.id, parsed.versionId),
          eq(lookupSetVersions.status, "DRAFT"),
        ),
      )
      .returning({ id: lookupSetVersions.id });
    if (!updated[0]) {
      throw new ConflictError("Lookup publication raced with another writer.", {
        lookupSetVersionId: parsed.versionId,
      });
    }
    return { lookupSetVersionId: parsed.versionId };
  }
}
