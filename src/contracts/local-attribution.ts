import { z } from "zod";

// Reject controls, invisible format characters (bidi overrides, zero-width) and line/paragraph
// separators before trimming, so a name cannot hide or visually imitate another name.
const localDisplayName = z.string()
  .refine(value => !/[\u0000-\u001f\u007f-\u009f\p{Cf}\p{Zl}\p{Zp}]/u.test(value), "Your name must not contain control or invisible formatting characters.")
  .transform(value => value.normalize("NFC"))
  .pipe(z.string().trim().min(1, "Enter your name.").max(80, "Your name must be 80 characters or fewer."));
export const browserActorSchema = z.object({ actorKey: z.uuid(), displayName: localDisplayName });

// Optional profile details are browser-local and never become HTTP actor headers.
export const localProfileSchema = z.object({
  displayName: localDisplayName,
  email: z.string().trim().max(254, "Email must be 254 characters or fewer.")
    .pipe(z.union([z.literal(""), z.email("Enter a valid email address.")])).default(""),
  initials: z.string().trim().max(8, "Use at most 8 characters for initials.")
    .refine(value => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value), "Use plain initials without control characters.").default(""),
});
export const browserProfileSchema = browserActorSchema.extend({
  email: localProfileSchema.shape.email, initials: localProfileSchema.shape.initials,
});
export type LocalProfile = z.infer<typeof localProfileSchema>;
export type BrowserProfile = z.infer<typeof browserProfileSchema>;
