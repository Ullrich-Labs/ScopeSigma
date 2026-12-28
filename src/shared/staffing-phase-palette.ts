// The workbook uses the light theme's versions of these CSS tokens for printing.
export const staffingPhasePalette = [
  { css: "var(--accent-subtle)", printArgb: "FFDDE6F5" },
  { css: "var(--secondary-subtle)", printArgb: "FFE6E0F2" },
  { css: "var(--success-subtle)", printArgb: "FFDFECE4" },
  { css: "var(--warning-subtle)", printArgb: "FFF4E8CF" },
] as const;

export function staffingPhasePaletteIndex(phaseIndex: number): number {
  return phaseIndex % staffingPhasePalette.length;
}
