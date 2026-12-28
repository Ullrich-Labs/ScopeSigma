import type { ScopeSigmaTransaction } from "@/db/client";
import { departments, projectDimensions, projectDimensionValues, resourceTypes, tags } from "@/db/schema";
import { storedTagName } from "@/domain/project-vocabulary";
import { newUuidV7 } from "@/shared/uuid";

type Definition =
  | { type: "TAG"; values: { category: string; name: string } }
  | { type: "PROJECT_DIMENSION"; values: { key: string; name: string; isMultiValue: boolean } }
  | { type: "PROJECT_DIMENSION_VALUE"; values: { dimensionId: string; key: string; label: string; sortOrder: number } }
  | { type: "RESOURCE_TYPE"; values: { key: string; name: string; sortOrder: number } }
  | { type: "DEPARTMENT"; values: { name: string; sortOrder: number } };

/** Used by both single-definition seeds and the additive setup batch. */
export async function insertVocabulary(tx: ScopeSigmaTransaction, projectId: string, definition: Definition) {
  const id = newUuidV7();
  let summaryJson: Record<string, unknown>;
  let eventType: string;
  switch (definition.type) {
    case "TAG":
      await tx.insert(tags).values({ id, projectId, ...definition.values, originalName: definition.values.name, normalizedName: storedTagName(definition.values.name) });
      summaryJson = { ...definition.values }; eventType = "TAG_CREATED"; break;
    case "PROJECT_DIMENSION":
      await tx.insert(projectDimensions).values({ id, projectId, ...definition.values, valueType: "CONTROLLED" });
      summaryJson = { ...definition.values }; eventType = "DIMENSION_CREATED"; break;
    case "PROJECT_DIMENSION_VALUE": {
      await tx.insert(projectDimensionValues).values({ id, projectId, ...definition.values, originalLabel: definition.values.label });
      const { dimensionId, key, label } = definition.values;
      summaryJson = { dimensionId, key, label }; eventType = "DIMENSION_VALUE_CREATED"; break;
    }
    case "RESOURCE_TYPE": {
      await tx.insert(resourceTypes).values({ id, projectId, ...definition.values, originalName: definition.values.name });
      const { key, name } = definition.values;
      summaryJson = { key, name }; eventType = "RESOURCE_TYPE_CREATED"; break;
    }
    case "DEPARTMENT":
      await tx.insert(departments).values({ id, projectId, ...definition.values, originalName: definition.values.name });
      summaryJson = { name: definition.values.name }; eventType = "DEPARTMENT_CREATED"; break;
  }
  return { id, subjectType: definition.type, eventType, summaryJson };
}
