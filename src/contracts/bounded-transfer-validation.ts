import { z } from "zod";

/**
 * Validate array elements separately before the whole-document parse. Empty arrays
 * stand in for large arrays. Small, length-constrained arrays are parsed inline
 * with at most one element beyond their maximum so their own size checks run
 * without validating a hostile collection. The final parse preserves normalization.
 */
export function boundedTransferIssues(schema: z.ZodType, input: unknown, limit: number, boundedArrays: ReadonlyMap<z.ZodType, number>): { issues: z.core.$ZodIssue[]; truncated: boolean } {
  const issues: z.core.$ZodIssue[] = [];
  type Unit = { schema: z.ZodType; value: unknown; path: PropertyKey[] };
  const pending: Iterator<Unit>[] = [[{ schema, value: input, path: [] }][Symbol.iterator]()];
  // Most array entries are flat scalar records. Cache which schemas can contain
  // an array so those entries need just one Zod parse and no copied object/paths.
  const arrayBearing = new WeakMap<z.ZodType, boolean>();
  function containsArray(current: z.ZodType): boolean {
    const cached = arrayBearing.get(current);
    if (cached !== undefined) return cached;
    let found = false;
    if (current instanceof z.ZodArray || current instanceof z.ZodLazy || current instanceof z.ZodDiscriminatedUnion) found = true;
    else if (current instanceof z.ZodOptional || current instanceof z.ZodNullable) found = containsArray(current.unwrap() as z.ZodType);
    else if (current instanceof z.ZodObject) found = Object.values(current.shape).some(field => containsArray(field as z.ZodType));
    arrayBearing.set(current, found);
    return found;
  }
  function substitute(current: z.ZodType, value: unknown, path: PropertyKey[]): unknown {
    if (!containsArray(current)) return value;
    if (current instanceof z.ZodOptional || current instanceof z.ZodNullable) {
      if (value == null) return value;
      return substitute(current.unwrap() as z.ZodType, value, path);
    }
    if (current instanceof z.ZodLazy) return substitute(current.unwrap() as z.ZodType, value, path);
    if (current instanceof z.ZodDiscriminatedUnion && value && typeof value === "object") {
      const discriminator = current.def.discriminator;
      const option = current.options.find(option => option instanceof z.ZodObject && option.shape[discriminator]?.safeParse((value as Record<string, unknown>)[discriminator]).success);
      return option ? substitute(option as z.ZodType, value, path) : value;
    }
    if (current instanceof z.ZodArray && Array.isArray(value)) {
      const maximum = boundedArrays.get(current);
      if (maximum !== undefined) return value.length <= maximum ? value : value.slice(0, maximum + 1);
      pending.push((function* () {
        for (let i = 0; i < value.length; i++) yield { schema: current.element as z.ZodType, value: value[i], path: [...path, i] };
      })());
      return [];
    }
    if (current instanceof z.ZodObject && value && typeof value === "object" && !Array.isArray(value)) {
      const copy = { ...value } as Record<string, unknown>;
      for (const [key, field] of Object.entries(current.shape)) if (key in copy) copy[key] = substitute(field as z.ZodType, copy[key], [...path, key]);
      return copy;
    }
    return value;
  }
  while (pending.length) {
    const next = pending.at(-1)!.next();
    if (next.done) { pending.pop(); continue; }
    const unit = next.value;
    const value = substitute(unit.schema, unit.value, unit.path);
    const parsed = unit.schema.safeParse(value);
    if (!parsed.success) for (const issue of parsed.error.issues) {
      if (issues.length >= limit) return { issues, truncated: true };
      issues.push({ ...issue, path: [...unit.path, ...issue.path] });
    }
  }
  return { issues, truncated: false };
}
