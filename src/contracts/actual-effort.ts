import { z } from "zod";

/** Plain non-negative decimal within numeric(18,6); never coerce input. */
export const actualEffortSchema = z.string().regex(/^\d{1,12}(?:\.\d{1,6})?$/, "Use a non-negative decimal with at most 12 digits before and 6 after the decimal point.").nullable();
