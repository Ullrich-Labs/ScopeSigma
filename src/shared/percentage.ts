import { decimal } from "@/domain/decimal";

const plainDecimal = /^\d+(?:\.\d+)?$/;
/** Presentation conversion only: never round or coerce invalid drafts. */
export function percentageFromRate(rate: string): string {
  return plainDecimal.test(rate) ? decimal(rate).times(100).toFixed() : rate;
}
export function rateFromPercentage(percentage: string): string {
  return plainDecimal.test(percentage) ? decimal(percentage).div(100).toFixed() : percentage;
}
export function bufferPercentageLabel(value: unknown): string {
  if (value === null || value === undefined || value === "") return "Not set";
  const text = String(value);
  return plainDecimal.test(text) ? `${percentageFromRate(text)} %` : text;
}
