import { z } from "zod";

/** Plain decimal from 0 to 100 with at most two decimals, within numeric(5,2) (ADR-104 decision 2); never coerce input. */
export const completionPercentSchema = z.string().regex(/^(?:100(?:\.0{1,2})?|\d{1,2}(?:\.\d{1,2})?)$/, "Use a number from 0 to 100 with at most 2 decimal places.").nullable();

/**
 * The editor's check for a typed completion: exactly the rule the server applies, so an entry the API would reject
 * (for example "050") is refused while typing instead of on save.
 */
export function completionFormatMessage(text: string): string | null {
  return completionPercentSchema.safeParse(text).success ? null
    : "Use a number from 0 to 100 with at most 2 decimal places, without extra leading zeros (50, not 050).";
}
