import { z } from "zod";

export const PHASE_MILESTONE_LABEL_LIMIT = 12;

export const phaseMilestoneLabelSchema = z.string().trim()
  .max(PHASE_MILESTONE_LABEL_LIMIT, "Use 12 characters or fewer for the milestone label.")
  .nullable().transform(label => label || null);
