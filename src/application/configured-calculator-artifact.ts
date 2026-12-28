import { isDeepStrictEqual } from "node:util";
import { configuredManifests, parseConfiguredDefinition } from "@/domain/calculators/configured-definition";
import { validateConfiguredPublication } from "@/domain/calculators/component-build-up-v1";

/** Admission checks complete, pinned artifacts rather than trusting arbitrary published JSON. */
export function configuredArtifactDifferences(familyKey: string, model: {
  configuredDefinitionJson: unknown; inputSchemaJson: unknown; componentManifestJson: unknown; roundingManifestJson: unknown; implementationReference: string;
}): string[] {
  try {
    const definition = parseConfiguredDefinition(model.configuredDefinitionJson);
    if (!/^configured_[a-z0-9_]+$/.test(familyKey) || !validateConfiguredPublication(definition).valid) return ["configured_definition_json"];
    const expected = configuredManifests(definition, familyKey);
    return (Object.keys(expected) as Array<keyof typeof expected>).filter(key => !isDeepStrictEqual(model[key], expected[key]));
  } catch { return ["configured_definition_json"]; }
}
