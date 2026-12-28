import type { CopyMapping, NamedCopyChoice } from "@/domain/project-copy/plan";
import { storedTagName } from "@/domain/project-vocabulary";

/** The automatic outcome a mapping row shows before the user chooses (D-208: "added" departments). */
export function mappingState(row: CopyMapping, options: Array<NamedCopyChoice & { label?: string }>, unmatchedLabel: string): string {
  const matches = options.filter(target => storedTagName(target.name) === storedTagName(row.source.name));
  const automatic = matches.length === 1 ? matches[0] : null;
  if (automatic) return `Match automatically to ${automatic.label ?? automatic.name}`;
  if (matches.length > 1) return "Multiple matches · choose a target";
  return row.outcome === "added" ? "No match yet · will be added to the target project (or choose a match or drop it)" : unmatchedLabel;
}
