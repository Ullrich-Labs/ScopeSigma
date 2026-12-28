import { tagKey } from "@/domain/project-refresh/units";
import { normalizeControlledName } from "@/domain/project-vocabulary";
import { transferIssueCollector, type TransferIssue } from "@/domain/project-transfer/issues";
import type { LifecycleState } from "@/shared/enumerations";

interface Tag { id: string; category: string; name: string }
interface Dimension { key: string; name: string; isMultiValue: boolean }
interface Value { id: string; key: string; label: string; dimensionKey: string }
type Lifecycle = { lifecycleState: LifecycleState };

const tagName = (tag: Tag) => JSON.stringify([normalizeControlledName(tag.category), normalizeControlledName(tag.name)]);
export const copyValueKey = (row: { dimensionKey: string; key: string }) => JSON.stringify([row.dimensionKey, row.key]);
const valueName = (row: Value) => JSON.stringify([row.dimensionKey, normalizeControlledName(row.label)]);

export function planCopyVocabulary(
  source: {
    tags: Tag[];
    dimensions: Array<Value & { dimensionName: string; isMultiValue: boolean; scopeItemRevisionId: string }>;
  },
  target: {
    tags: Array<Tag & Lifecycle>;
    dimensions: Array<Dimension & { id: string }>;
    values: Array<Omit<Value, "dimensionKey"> & Lifecycle & { dimensionId: string; sortOrder: number }>;
  },
) {
  const result = { errors: [] as TransferIssue[], warnings: [], truncatedIssueCount: 0 };
  const issue = transferIssueCollector(result);
  const addedTags = new Map<string, Tag>();
  const addedDimensions = new Map<string, Dimension>();
  const addedValues = new Map<string, Value>();

  const targetTags = new Map(target.tags.map(row => [tagKey(row), row]));
  const tagNames = new Set(target.tags.map(tagName));
  for (const tag of new Map(source.tags.map(row => [tagKey(row), row])).values()) {
    const key = tagKey(tag), existing = targetTags.get(key);
    if (existing?.lifecycleState === "RETIRED" || (!existing && tagNames.has(tagName(tag)))) {
      issue("E_COPY_TAG", "/tags", `The tag “${tag.category}: ${tag.name}” conflicts with a target tag. Resolve the vocabulary conflict and preview again.`, key);
    } else if (!existing) {
      tagNames.add(tagName(tag));
      addedTags.set(key, { id: tag.id, category: tag.category, name: tag.name });
    }
  }

  const targetDimensions = new Map(target.dimensions.map(row => [row.key, row]));
  const dimensionKeys = new Map(target.dimensions.map(row => [row.id, row.key]));
  const values = target.values.map(row => ({ ...row, dimensionKey: dimensionKeys.get(row.dimensionId)! }));
  const targetValues = new Map(values.map(row => [copyValueKey(row), row]));
  const valueNames = new Set(values.map(valueName));
  const lastOrder = new Map<string, number>();
  for (const row of values) lastOrder.set(row.dimensionKey, Math.max(lastOrder.get(row.dimensionKey) ?? -1, row.sortOrder));

  const selected = new Set<string>();
  for (const row of source.dimensions) {
    const dimension = targetDimensions.get(row.dimensionKey);
    const selectedKey = JSON.stringify([row.scopeItemRevisionId, row.dimensionKey]);
    if (dimension?.isMultiValue === false && selected.has(selectedKey)) {
      issue("E_COPY_DIMENSION_CARDINALITY", "/dimensions", `The target dimension “${dimension.name}” allows only one value per item.`, row.dimensionKey);
    }
    selected.add(selectedKey);
    if (!dimension && !addedDimensions.has(row.dimensionKey)) {
      addedDimensions.set(row.dimensionKey, { key: row.dimensionKey, name: row.dimensionName, isMultiValue: row.isMultiValue });
    }
    const key = copyValueKey(row), existing = targetValues.get(key);
    if (addedValues.has(key)) continue;
    if (existing && existing.label !== row.label) {
      issue("E_COPY_DIMENSION_VALUE", "/dimensions", `The value “${row.dimensionName}: ${row.label}” shares a key with the target value “${existing.label}”. Resolve the vocabulary conflict and preview again.`, key);
    } else if (existing?.lifecycleState === "RETIRED" || (!existing && valueNames.has(valueName(row)))) {
      issue("E_COPY_DIMENSION_VALUE", "/dimensions", `The value “${row.dimensionName}: ${row.label}” conflicts with a target value. Resolve the vocabulary conflict and preview again.`, key);
    } else if (!existing) {
      valueNames.add(valueName(row));
      addedValues.set(key, { id: row.id, key: row.key, label: row.label, dimensionKey: row.dimensionKey });
    }
  }
  const orderedValues = [...addedValues.values()].map(row => {
    const sortOrder = (lastOrder.get(row.dimensionKey) ?? -1) + 1;
    if (sortOrder > 2_147_483_647) issue("E_COPY_DIMENSION_ORDER", "/dimensions", "There is no room to append another dimension value.", row.dimensionKey);
    lastOrder.set(row.dimensionKey, sortOrder);
    return { ...row, sortOrder };
  });

  return { errors: result.errors, tags: [...addedTags.values()], dimensions: [...addedDimensions.values()], values: orderedValues };
}
