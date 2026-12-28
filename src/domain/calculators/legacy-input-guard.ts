import { normalizeSize } from "./versions/260722-v1/legacy-lookups";

// Deliberately the published calculator's numeric-size pattern, not its storage
// precision schema. Numeric blank-type inputs retain ADR-021 formula parity.
const NON_NEGATIVE = /^\d+(?:\.\d+)?$/;

/** D-119 applies only to new calculations; published calculators remain replayable. */
export function legacyInputGuard(inputs: Record<string, unknown>) {
  const { workPackageType, sizeOrDirectHours } = inputs;
  // Leave malformed shapes to the calculator's INVALID_INPUT validation.
  if (typeof workPackageType !== "string" || typeof sizeOrDirectHours !== "string") return null;
  const size = sizeOrDirectHours.trim();
  if (workPackageType.trim() || !size || normalizeSize(size) || NON_NEGATIVE.test(size)) return null;
  // Quote at most 40 characters: transfer files do not cap this text before the calculator does.
  const quoted = size.length > 40 ? `${size.slice(0, 40)}…` : size;
  return {
    code: "BLANK_TYPE_UNKNOWN_SIZE" as const,
    path: ["inputsJson", "sizeOrDirectHours"],
    message: `“${quoted}” is not a size. Without a work package type it counts as 0 base and planning hours. Choose a type and a size (XS–XL or hours), or clear the size.`,
    size: quoted,
  };
}

/** Derived display text only: never add this notice to immutable stored warnings. */
export function legacyInputNotice(family: string | undefined, inputs: Record<string, unknown>) {
  const issue = family === "legacy_psp" ? legacyInputGuard(inputs) : null;
  return issue ? `Size “${issue.size}” is not a size and has no effect because no work package type is set (0 base and planning hours). To save changes, choose a type and a size, or clear the size; clearing it keeps the totals the same.` : null;
}
