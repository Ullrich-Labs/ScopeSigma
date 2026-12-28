import { z } from "zod";

export const setupText = (max: number) => z.string()
  .refine(value => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value), "Use text without control or invisible formatting characters.")
  .pipe(z.string().trim().min(1).max(max));

export const projectIdentitySchema = z.strictObject({ code: setupText(100), name: setupText(300) });
