import { CircleHelp } from "lucide-react";
import { savedStateExplanation } from "@/features/help/field-help";
import { HelpTooltip } from "@/features/help/field-help-trigger";

export function SavedState({ sequence, refreshing = false }: { sequence?: number; refreshing?: boolean }) {
  if (sequence === undefined) {
    return <HelpTooltip inline className="tool-button icon-button" label="Help: Saved state" trigger={<CircleHelp size={14} aria-hidden="true" />}>
      {savedStateExplanation}
    </HelpTooltip>;
  }
  return <HelpTooltip inline className="text-action" trigger={refreshing ? "Refreshing…" : `Saved state ${sequence}`}>
    {savedStateExplanation}
  </HelpTooltip>;
}
