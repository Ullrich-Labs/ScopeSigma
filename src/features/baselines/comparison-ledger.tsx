"use client";
import { phaseAnnotationLabels } from "./presentation";
import { allocationLabel, plainLabel } from "@/shared/plain-language";

import { phaseResolutionText as phaseResolutionLabel } from "@/shared/plain-language";
import { useMemo, useState, type ReactNode } from "react";
import { SavedState } from "@/features/shell/saved-state";
import { usePaneActivityHeader } from "./pane-activity-header";
import type { BaselineComparison, ScopeItemDelta } from "@/contracts/baseline-delta";
import { decimal, fixedDecimal } from "@/domain/decimal";
import { formatBaselineHours as formatHours } from "@/features/baselines/format-baseline";

export const zeroAmount = (value: string) => /^-?0(?:\.0+)?$/.test(value);
export const readable = plainLabel;
export const signedAmount = (value: string) => `${!zeroAmount(value) && !value.startsWith("-") ? "+" : ""}${formatHours(value)}`;

export function DeltaNumber({ value, units = "" }: { value: string | null; units?: string }) {
  return <span className="delta-number">{value === null ? "Unknown" : `${signedAmount(value)}${units}`}</span>;
}

export function PagedTable<T>({ rows, headings, numericColumns = [], caption, rowKey, render }: {
  rows: T[]; headings: string[]; numericColumns?: readonly number[]; caption: string; rowKey: (row: T) => string; render: (row: T) => ReactNode;
}) {
  const [page, setPage] = useState(0);
  const pageCount = Math.max(1, Math.ceil(rows.length / 50));
  const current = Math.min(page, pageCount - 1);
  return <>
    <div className="detail-table-wrap"><table className="detail-table delta-table">
      <caption className="sr-only">{caption}</caption><thead><tr>{headings.map((heading, index) => <th key={heading} scope="col" className={numericColumns.includes(index) ? "numeric" : undefined}>{heading}</th>)}</tr></thead>
      <tbody>{rows.slice(current * 50, current * 50 + 50).map(row => <tr key={rowKey(row)}>{render(row)}</tr>)}
        {rows.length === 0 && <tr><td colSpan={headings.length} className="muted">No matching rows.</td></tr>}</tbody>
    </table></div>
    <div className="delta-pagination" role={pageCount > 1 ? "navigation" : "group"} aria-label={`${caption} pages`}><span>{rows.length ? `${current * 50 + 1}–${Math.min((current + 1) * 50, rows.length)} of ${rows.length}` : "0 rows"}</span>
      {pageCount > 1 && <><button className="tool-button" disabled={current === 0} onClick={() => setPage(current - 1)}>Previous</button>
        <span>Page {current + 1} of {pageCount}</span><button className="tool-button" disabled={current + 1 >= pageCount} onClick={() => setPage(current + 1)}>Next</button></>}</div>
  </>;
}

export type LedgerSelection = {
  kind: "effort" | "phase"; title: string; legIds: string[]; expected: string; note?: string; savedState?: number;
} | {
  kind: "resource"; title: string; legIds: string[]; expectedUnits: string; expectedHours: string | null; note?: string;
};

function ItemLabel({ item, side }: { item: ScopeItemDelta | undefined; side: "A" | "B" }) {
  const scope = side === "A" ? item?.before : item?.after;
  return <>{scope?.title ?? "Unknown work package"}<small>{side === "A" ? item?.beforePath : item?.afterPath}</small></>;
}

const sum = (values: string[]) => fixedDecimal(values.reduce((total, value) => total.add(value), decimal("0")), 6);

/**
 * The Contributions ledger as a wide, non-modal activity in the details pane (D-137 / ADR-075 §2, §3.6; previously
 * a large modal). The Baselines screen binds it to project + A + B + metric + selection and clears it when any of
 * them changes. The pane frame's × keeps the name "Close contributions"; the D-135 footer has Close.
 */
export function ContributionsPane({ comparison, selection, onClose }: {
  comparison: BaselineComparison; selection: LedgerSelection; onClose: () => void;
}) {
  // A new selection moves focus to its heading, as the modal did, so keyboard and screen-reader users land on it.
  const { header, fullTitle } = usePaneActivityHeader({ eyebrow: "Exact signed contributions", id: "delta-ledger-title", title: selection.title, focusKey: selection });
  const savedState = selection.kind === "resource" ? undefined : selection.savedState;
  const annotations = useMemo(() => phaseAnnotationLabels(comparison), [comparison]);
  const selectedIds = new Set(selection.legIds);
  const items = new Map(comparison.items.map(item => [item.scopeItemId, item]));
  const effort = selection.kind === "effort" ? comparison.legs.filter(leg => selectedIds.has(leg.id)) : [];
  const phase = selection.kind === "phase" ? comparison.phaseLedger.legs.filter(leg => selectedIds.has(leg.id)) : [];
  const resource = selection.kind === "resource" ? comparison.resourceLedger.legs.filter(leg => selectedIds.has(leg.id)) : [];
  const actual = sum((selection.kind === "effort" ? effort : phase).map(leg => leg.signedAmount));
  const units = sum(resource.flatMap(leg => leg.signedAssignmentUnits === null ? [] : [leg.signedAssignmentUnits]));
  const unknownHours = resource.some(leg => leg.assignmentUnits !== null && leg.signedResourceDemandHours === null);
  const hours = unknownHours ? null : sum(resource.flatMap(leg => leg.signedResourceDemandHours === null ? [] : [leg.signedResourceDemandHours]));
  const count = effort.length + phase.length + resource.length;
  const matches = count === selectedIds.size && (selection.kind === "resource"
    ? decimal(units).eq(selection.expectedUnits) && (hours === null ? selection.expectedHours === null : selection.expectedHours !== null && decimal(hours).eq(selection.expectedHours))
    : decimal(actual).eq(selection.expected));

  return <section className="pane-activity delta-ledger" aria-labelledby={savedState === undefined ? "delta-ledger-title" : "delta-ledger-title delta-ledger-state"}>
    {header}
      <div className="details-pane__scroll pane-activity__body delta-ledger-content">{fullTitle}
        {savedState !== undefined && <p id="delta-ledger-state"><SavedState sequence={savedState} /></p>}
        <p className="detail-note">Baseline A values are subtracted and Baseline B values are added. {count === 1 ? "This 1 entry makes up" : `All ${count} entries make up`} the total. Changing pages only affects which rows are shown.</p>
        {selection.note && <p className="warning-note">{selection.note}</p>}
        <p data-tour="contributions-read" className={matches ? "delta-reconciliation" : "inline-error"} role="status">{selection.kind === "resource"
          ? <>Signed total: <DeltaNumber value={units} units=" FTE" /> · <DeltaNumber value={hours} units=" resource hours" /></>
          : <>Signed total: <DeltaNumber value={actual} units=" h" /> · Reported delta: <DeltaNumber value={selection.expected} units=" h" /></>}
          <strong>{matches ? " · Exact match" : " · Totals do not match"}</strong></p>
        {selection.kind === "effort" && <PagedTable rows={effort} caption="Effort ledger contributions" rowKey={leg => leg.id} numericColumns={[3, 4]}
          headings={["Side", "Work package / path", "Component / revision", "Stored h", "Signed h"]} render={leg => <>
            <td>{leg.side}</td><td><strong>{leg.code ?? "No code"} · {leg.title}</strong><small>{leg.path}</small></td>
            <td>{leg.componentLabel}<details><summary>Technical details</summary><dl className="detail-list">
              <div><dt>Work package</dt><dd>{leg.scopeItemId}</dd></div><div><dt>Scope revision</dt><dd>{leg.scopeRevisionId}</dd></div>
              <div><dt>Estimate</dt><dd>{leg.estimateId}</dd></div><div><dt>Estimate revision</dt><dd>{leg.estimateRevisionId}</dd></div>
              <div><dt>Ledger entry</dt><dd>{leg.id}</dd></div><div><dt>Component key</dt><dd>{leg.componentKey}</dd></div></dl></details></td><td className="numeric">{formatHours(leg.amount)}</td><td className="numeric"><DeltaNumber value={leg.signedAmount} /></td>
          </>} />}
        {selection.kind === "phase" && <PagedTable rows={phase} caption="Phase allocation contributions" rowKey={leg => leg.id} numericColumns={[3, 4]}
          headings={["Side", "Work package", "Phase / allocation target", "Stored h", "Signed h"]} render={leg => <>
            <td>{leg.side}</td><td><ItemLabel item={items.get(leg.scopeItemId)} side={leg.side} /></td><td>{leg.phaseName}<small>{allocationLabel(leg.target)}</small><small>{annotations.get(leg.phaseAnnotation)?.label ?? leg.phaseAnnotation} · {phaseResolutionLabel(leg.phaseResolutionMode)}</small>
              <details><summary>Technical details</summary><dl className="detail-list"><div><dt>Phase</dt><dd>{leg.phaseId}</dd></div>
                <div><dt>Saved phase context</dt><dd>{annotations.get(leg.phaseAnnotation)?.technical ?? leg.phaseAnnotation}</dd></div><div><dt>Saved phase revision</dt><dd>{leg.savedPhaseRevisionId}</dd></div><div><dt>Effective phase revision</dt><dd>{leg.phaseRevisionId}</dd></div><div><dt>Estimate revision</dt><dd>{leg.estimateRevisionId}</dd></div><div><dt>Ledger entry</dt><dd>{leg.id}</dd></div></dl></details></td>
            <td className="numeric">{formatHours(leg.amount)}</td><td className="numeric"><DeltaNumber value={leg.signedAmount} /></td>
          </>} />}
        {selection.kind === "resource" && <PagedTable rows={resource} caption="Resource demand contributions" rowKey={leg => leg.id} numericColumns={[3, 4]}
          headings={["Side", "Work package", "Resource / phase", "Signed FTE", "Signed demand h"]} render={leg => <>
            <td>{leg.side}</td><td><ItemLabel item={items.get(leg.scopeItemId)} side={leg.side} /></td><td>{leg.resourceName}<small>{annotations.get(leg.phaseAnnotation)?.label ?? leg.phaseAnnotation}</small><small>{phaseResolutionLabel(leg.phaseResolutionMode)}</small>
              <details><summary>Technical details</summary><dl className="detail-list"><div><dt>Hours using the baseline phase duration</dt><dd>{leg.companionDemandHours ?? "Unknown"} h</dd></div><div><dt>Effect of older saved phase versions</dt><dd>{leg.legacyPinningEffectHours ?? "Unknown"} h</dd></div><div><dt>Scope revision</dt><dd>{leg.scopeRevisionId}</dd></div>
                <div><dt>Saved phase context</dt><dd>{annotations.get(leg.phaseAnnotation)?.technical ?? leg.phaseAnnotation}</dd></div><div><dt>Saved phase revision</dt><dd>{leg.savedPhaseRevisionId ?? "None"}</dd></div><div><dt>Resource type</dt><dd>{leg.resourceTypeId}</dd></div><div><dt>Effective phase revision</dt><dd>{leg.phaseRevisionId ?? "Qualitative requirement"}</dd></div><div><dt>Ledger entry</dt><dd>{leg.id}</dd></div></dl></details></td>
            <td className="numeric">{leg.signedAssignmentUnits === null ? "Qualitative" : <DeltaNumber value={leg.signedAssignmentUnits} />}</td>
            <td className="numeric">{leg.assignmentUnits === null ? "Excluded" : <DeltaNumber value={leg.signedResourceDemandHours} />}</td>
          </>} />}
      </div><footer className="details-pane__footer dialog-workflow-footer pane-activity__footer"><span className="pane-activity__note">Locked baseline snapshot</span><button type="button" className="tool-button" onClick={onClose}>Close</button></footer>
  </section>;
}
