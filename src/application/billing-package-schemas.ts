import { z } from "zod";

/** Billing package commands (D-222 / ADR-118); the service adds project and actor. */
const text = (max: number) => z.string().trim().min(1, "Enter a value.").max(max, `Use at most ${max} characters.`);
const modul = z.string().trim().max(100, "Use at most 100 characters.").nullable().transform(value => value === "" ? null : value);
export const billingPackageValues = { code: text(40), name: text(200), modul };
const mutation = { requestId: z.uuid(), changeSetId: z.uuid() };
export const billingPackageCreateCommandSchema = z.strictObject({ action: z.literal("billingPackage.create"), ...mutation, ...billingPackageValues });
export const billingPackageReviseCommandSchema = z.strictObject({
  action: z.literal("billingPackage.revise"), ...mutation, billingPackageId: z.uuid(), baseRevisionId: z.uuid(), ...billingPackageValues,
});
export const billingPackageRetireCommandSchema = z.strictObject({
  action: z.literal("billingPackage.retire"), ...mutation, billingPackageId: z.uuid(), baseRevisionId: z.uuid(),
});
