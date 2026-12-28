import { describe, expect, it } from "vitest";
import { managedModelArtifactDifferences, requireManagedModel } from "@/application/legacy-definitions";
import { managedModels } from "@/domain/calculators/registry";
import publishedInputSchemas from "@/domain/calculators/versions/260722-v2/published-input-schemas.json" with { type: "json" };

// A JSON round trip models PostgreSQL jsonb reads of the pre-upgrade publication.
function publishedReader(key: keyof typeof publishedInputSchemas, overrides: Record<string, unknown> = {}) {
  const definition = managedModels[key];
  const row = JSON.parse(JSON.stringify({ familyKey: key, model: {
    ...definition, status: "PUBLISHED", inputSchemaJson: publishedInputSchemas[key], ...overrides,
  } }));
  const query = { from: () => query, innerJoin: () => query, where: async () => [row] };
  return { select: () => query } as unknown as Parameters<typeof requireManagedModel>[0];
}

describe("published calculator compatibility", () => {
  for (const key of ["legacy_psp", "direct_hours"] as const) {
    it(`accepts the original ${key} publication after dependency upgrades`, async () => {
      await expect(requireManagedModel(publishedReader(key), "existing-version", key)).resolves.toMatchObject({ key });
      const properties = publishedInputSchemas[key].properties;
      // Preserve the original nullable-string representation, rather than the
      // equivalent type array emitted by newer Zod JSON schema generators.
      const nullable = "sourceFormula" in properties ? properties.sourceFormula
        : properties.selectedEffortOverride.anyOf[0]!.properties!.sourceFormula;
      expect(nullable).toEqual({ anyOf: [{ type: "string" }, { type: "null" }] });
    });

    it(`still rejects altered ${key} publication metadata`, async () => {
      for (const overrides of [
        { inputSchemaJson: {} }, { componentManifestJson: {} }, { roundingManifestJson: {} },
        { implementationReference: "different-calculator.ts" }, { version: "different-version" }, { status: "DRAFT" },
      ]) {
        await expect(requireManagedModel(publishedReader(key, overrides), "existing-version", key))
          .rejects.toThrow("Published model does not match");
      }
    });
  }
});

describe("ADR-108 publication artifacts", () => {
  for (const key of ["service", "admin_duration"] as const) {
    it(`matches the frozen ${key} artifact and refuses tampered metadata`, () => {
      const definition = managedModels[key];
      expect(managedModelArtifactDifferences(key, definition)).toEqual([]);
      expect(managedModelArtifactDifferences(key, { ...definition, inputSchemaJson: {} })).toEqual(["input_schema_json"]);
    });
  }
});
