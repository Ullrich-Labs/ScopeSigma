/** Shared glossary for comparisons in either direction; A need not be older. */
export function vocabularyComparisonLabel(before: string | null | undefined, after: string | null | undefined, baselineA: string): string {
  const label = after ?? before ?? "Unknown choice";
  return before != null && after != null && before !== after ? `${after} (called "${before}" in ${baselineA})` : label;
}
export const vocabularyRenameHelp = "Old baselines and reports keep the old name.";
export const vocabularyRetireHelp = "Retired choices stay on items that already use them, but cannot be picked again. This cannot be undone. If you want to reuse this name later, rename the choice before retiring it.";
export const vocabularyChoiceLabel = (label: string, lifecycleState?: string) => lifecycleState === "RETIRED" ? `${label} · Retired` : label;
