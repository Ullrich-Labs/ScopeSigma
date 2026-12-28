"use client";
import { ArrowRight, CircleAlert, CircleCheck } from "lucide-react";
import type { BaselineComparison } from "@/contracts/baseline-delta";
import { formatBaselineHours as formatHours } from "@/features/baselines/format-baseline";
import { DeltaNumber } from "@/features/baselines/comparison-ledger";
import { MessageAction, MessageBar } from "@/features/shell/message-bar";

/**
 * The Baselines summary bar and comparison messages (D-137 / ADR-075 §2, slice 13b). Pure presentation: the
 * Baselines screen places the bars in the shell message stack and the identifier list in the card body.
 */

/** Identifier warnings repeat or reuse a display code; comparisons still match saved items by identity. */
export const identifierWarnings = (c: BaselineComparison) => c.warnings.filter(warning => warning.startsWith("Code "));
const otherWarnings = (c: BaselineComparison) => c.warnings.filter(warning => !warning.startsWith("Code "));

/** Summary bar: A h · B h · B − A · reconciliation in words · View all contributions. */
export function ComparisonSummary({ comparison: c, onContributions }: { comparison: BaselineComparison; onContributions: () => void }) {
  const Icon = c.reconciled ? CircleCheck : CircleAlert;
  return <div className="summary-bar baseline-summary" role="group" aria-label="Comparison summary">
    <div className="summary-tile"><span>Baseline A</span><strong><span data-testid="delta-total-a">{formatHours(c.totalA)}</span><small>h</small></strong></div>
    <div className="summary-tile"><span>Baseline B</span><strong><span data-testid="delta-total-b">{formatHours(c.totalB)}</span><small>h</small></strong></div>
    <div className="summary-tile"><span>B − A</span><strong><span data-testid="delta-net"><DeltaNumber value={c.delta} /></span><small>h</small></strong></div>
    {/* The words carry the result; the icon shape and colour only repeat it (invariant 20). */}
    <div className="summary-tile baseline-reconciliation" data-reconciled={c.reconciled} data-testid="delta-reconciled" role="status">
      <strong><Icon size={15} aria-hidden="true" />{c.reconciled ? "The change adds up exactly" : "Totals do not match"}</strong></div>
    <div className="summary-tile baseline-contributions">
      <button type="button" className="tool-button delta-total-drill" onClick={onContributions}>View all contributions <ArrowRight size={14} aria-hidden="true" /></button></div>
  </div>;
}

/** A reconciliation failure as an error bar (shown before every other message). */
export function ReconciliationError({ comparison: c }: { comparison: BaselineComparison }) {
  return c.reconciled ? null : <MessageBar tone="error" role="alert" title="Totals do not match.">The individual changes do not add up to the total difference between the two baselines.</MessageBar>;
}

/**
 * Comparison warnings: identifier warnings as one counted bar whose Show details reveals the full list in the
 * card body (the message area is height-capped), and every other warning as its own bar.
 */
export function ComparisonWarnings({ comparison: c, expanded, listId, onToggle }: {
  comparison: BaselineComparison; expanded: boolean; listId: string; onToggle: () => void;
}) {
  const identifiers = identifierWarnings(c);
  return <>
    {identifiers.length ? <MessageBar tone="warning" className="delta-identifier-warnings" title={`Identifier warnings (${identifiers.length}).`}
      actions={<MessageAction expanded={expanded} controls={expanded ? listId : undefined} onClick={onToggle}>{expanded ? "Hide details" : "Show details"}</MessageAction>}>
      Some display codes repeat or refer to different items. Comparisons match the saved items by their unique identities.
    </MessageBar> : null}
    {otherWarnings(c).map((warning, index) => <MessageBar key={index} tone="warning" role="note">{warning}</MessageBar>)}
  </>;
}

/** The complete identifier warning messages, shown in the card body above the comparison sub-tabs. */
export function IdentifierWarningList({ comparison: c, id }: { comparison: BaselineComparison; id: string }) {
  const identifiers = identifierWarnings(c);
  return <section id={id} className="baseline-warning-list" aria-labelledby={`${id}-title`}>
    <h2 id={`${id}-title`}>Identifier warnings ({identifiers.length})</h2>
    <ul>{identifiers.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
  </section>;
}
