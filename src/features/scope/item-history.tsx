import { SavedState } from "@/features/shell/saved-state";
import { countLabel } from "@/shared/display-text";
import { reasonLabel, commercialModeLabel, historicalModelFamily, hasTechnicalValue, plainFieldValue, plainLabel } from "@/shared/plain-language";
import { useState } from "react";
import type { HistoryField, ScopeItemDetail, WorkspaceHistoryRevision } from "@/contracts/scope-workspace";
import { baselinesWindowNotice, formatHistoryTimestamp, formatHistoryValue, historyFieldLabel, historyStatuses, historyTextNeedsFocus, historyWindowNotice } from "@/features/scope/history-format";
import { significantDecimal } from "@/shared/decimal-text";

const historyDecimalFields = new Set(["actualEffortHours", "completionPercent", "expectedEffortHours", "contingencyHours", "commercialBufferHours", "quotedEffortHours"]);

function Status({ status }: { status: HistoryField["status"] }) {
  const { label, glyph } = Object.hasOwn(historyStatuses, status) ? historyStatuses[status] : { label: status, glyph: "!" };
  return <span className={`history-status history-status-${status.toLowerCase()}`}><span aria-hidden="true">{glyph}</span> {label}</span>;
}

function StoredValue({ value, label, field }: { field: string; value: HistoryField["previous"]; label: string }) {
  const { text: verbatim, kind, notices } = formatHistoryValue(value);
  // #925: a stored decimal scalar shows its significant digits ("12.500000" → "12.5"); collections stay verbatim.
  const storedText = kind === "stored" && !value.truncated && historyDecimalFields.has(field) ? significantDecimal(verbatim) : verbatim;
  const text = field === "contractType" && value.present && !value.truncated && value.value === null ? "Not set"
    : kind === "stored" && !hasTechnicalValue(value.value, field) ? plainFieldValue(field, storedText) : storedText;
  const technical = kind === "stored" && (hasTechnicalValue(value.value, field) || hasTechnicalValue(storedText, field) || ["inputs", "inputsJson", "trace", "components", "allocations", "resourceAssignments", "tags", "dimensions", "warnings"].includes(field) && value.truncated && /^[\[{]/.test(storedText));
  const mode = typeof value.value === "object" && value.value !== null && !Array.isArray(value.value) && Object.hasOwn(value.value, "commercialMode") ? value.value.commercialMode : undefined;
  const focusable = historyTextNeedsFocus(text, value.truncated);
  return <>{notices.map(notice => <p className="history-value-notice" key={notice}>{notice}</p>)}
    <div className="history-value" role={focusable ? "group" : undefined} tabIndex={focusable ? 0 : undefined} aria-label={focusable ? label : undefined}>
      {typeof mode === "string" ? <p>Commercial mode: {commercialModeLabel(mode, historicalModelFamily(value.value))}</p> : null}{technical ? <details><summary>Technical details: saved value</summary><pre>{text}</pre></details> : kind === "sentinel" ? <em className="history-sentinel">{text}</em> : text}
    </div></>;
}

function MetadataText({ entry, field, text }: { entry: WorkspaceHistoryRevision; field: string; text: string }) {
  const focusable = historyTextNeedsFocus(text, entry.metadataTruncated.includes(field));
  return <span className="history-text" role={focusable ? "group" : undefined} tabIndex={focusable ? 0 : undefined}
    aria-label={focusable ? `${plainLabel(entry.kind)} change – ${historyFieldLabel(field)}` : undefined}>{text}</span>;
}

function ComparisonTable({ entry, fields }: { entry: WorkspaceHistoryRevision; fields: HistoryField[] }) {
  return <table className="history-comparison"><caption className="sr-only">{plainLabel(entry.kind)} change field comparison</caption>
    <colgroup><col className="history-field-column" /><col /><col /></colgroup>
    <thead><tr><th scope="col">Field</th><th scope="col">Before</th><th scope="col"><span aria-hidden="true">→ </span>After</th></tr></thead>
    <tbody>{fields.map(field => <tr key={field.field}>
      <th scope="row"><span className="history-field-name">{historyFieldLabel(field.field)}</span><Status status={field.status} /></th>
      <td><StoredValue field={field.field} value={field.previous} label={`${plainLabel(entry.kind)} change – ${historyFieldLabel(field.field)} – before`} /></td>
      <td><StoredValue field={field.field} value={field.next} label={`${plainLabel(entry.kind)} change – ${historyFieldLabel(field.field)} – after`} /></td>
    </tr>)}</tbody></table>;
}

function CarriedFields({ entry, fields }: { entry: WorkspaceHistoryRevision; fields: HistoryField[] }) {
  const [open, setOpen] = useState(false);
  return <details className="history-carried" open={open} onToggle={event => { if (event.target === event.currentTarget) setOpen(event.currentTarget.open); }}>
    <summary><Status status="UNCHANGED" /> · {countLabel(fields.length, "field", "fields")}</summary>
    {open ? <dl className="history-carried-values">{fields.map(field => <div key={field.field}><dt>{historyFieldLabel(field.field)}</dt>
      <dd><StoredValue field={field.field} value={field.next} label={`${plainLabel(entry.kind)} change – ${historyFieldLabel(field.field)} – carried forward`} /></dd>
    </div>)}</dl> : null}
  </details>;
}

function HistoryEntry({ entry, newest, expanded, onExpanded }: { entry: WorkspaceHistoryRevision; newest: boolean; expanded: boolean; onExpanded: (open: boolean) => void }) {
  const [open, setOpen] = useState(newest);
  const changed = entry.fields.filter(field => field.status !== "UNCHANGED");
  const incomplete = changed.filter(field => field.status === "INCOMPLETE").length;
  const carried = entry.fields.filter(field => field.status === "UNCHANGED");
  const previous = entry.previousRevision;
  return <article className="history-entry" data-comparison={entry.comparison}>
    <details className="history-change" open={expanded} onToggle={event => { if (event.target === event.currentTarget) onExpanded(event.currentTarget.open); }}>
      <summary className="history-change-summary"><time dateTime={entry.change.at} title={entry.change.at}>{formatHistoryTimestamp(entry.change.at)}</time><span>{plainLabel(entry.kind)} · {entry.comparison === "CREATION" ? "Created" : entry.changedFields.map(historyFieldLabel).join(", ") || "Revision"}{entry.incompleteFields.length ? ` · ! ${entry.incompleteFields.length} incomplete` : ""}</span></summary>
    <div className="history-heading"><h4>{plainLabel(entry.kind)} change</h4></div>
    <p><MetadataText entry={entry} field="title" text={entry.title} /></p>
    <dl className="detail-list history-context">
      <div><dt>Change Set code</dt><dd><MetadataText entry={entry} field="code" text={entry.change.code ?? "No code"} /></dd></div>
      <div><dt>Reason</dt><dd>{reasonLabel(entry.change.reason)}</dd></div>
      <div><dt>Explanation</dt><dd><MetadataText entry={entry} field="explanation" text={entry.change.explanation} /></dd></div>
      <div><dt>Source</dt><dd>{plainFieldValue("sourceType", entry.change.sourceType)}{entry.change.sourceReference ? <details><summary>Technical details: source</summary><MetadataText entry={entry} field="sourceReference" text={entry.change.sourceReference} /></details> : null}</dd></div>
      <div><dt>Person</dt><dd><p><MetadataText entry={entry} field="actorName" text={entry.change.actorName} /></p></dd></div>
      <div><dt>Timestamp</dt><dd><time dateTime={entry.change.at} title={entry.change.at}>{formatHistoryTimestamp(entry.change.at)}</time></dd></div>
      <div><dt>Lifecycle</dt><dd>{plainFieldValue("lifecycleState", entry.lifecycle)}</dd></div>
    </dl>
    {entry.metadataTruncated.length ? <p className="history-notice">! Shortened details for {entry.metadataTruncated.map(historyFieldLabel).join(", ")}. Full text is not shown here.</p> : null}
    <p className="detail-note">{previous ? "Compared with the previous saved version" : "Created (no earlier version)"}</p>
    <details className="history-identities"><summary>Technical details</summary><dl className="detail-list">
      <div><dt>Entity ID</dt><dd title={entry.entityId}>{entry.entityId}</dd></div>
      <div><dt>{plainLabel(entry.kind)} revision</dt><dd>{entry.revisionNumber}</dd></div>
      <div><dt>Revision ID</dt><dd title={entry.revisionId}>{entry.revisionId}</dd></div>
      {previous ? <div><dt>Previous revision ID</dt><dd title={previous.revisionId}>{previous.revisionId}<small>Revision {previous.revisionNumber} · sequence #{previous.sequence}</small></dd></div> : null}
      <div><dt>Change Set ID</dt><dd title={entry.change.changeSetId}>{entry.change.changeSetId}</dd></div>
      <div><dt>Sequence</dt><dd>{entry.change.sequence}</dd></div>
      <div><dt>Attribution type</dt><dd>{entry.actorAssurance === "ENTRA_VERIFIED" ? "Signed-in attribution" : "Local attribution"}</dd></div>
      <div><dt>Actor ID</dt><dd title={entry.actorId}>{entry.actorId}</dd></div>
    </dl></details>
    <details className="history-fields" open={open} onToggle={event => { if (event.target === event.currentTarget) setOpen(event.currentTarget.open); }}>
      <summary>Field comparison · {changed.length - incomplete} added / changed · <span className={incomplete ? "history-incomplete-count" : undefined}>{incomplete ? <span aria-hidden="true">! </span> : null}{incomplete} incomplete</span> · {carried.length} carried forward</summary>
      {open ? <>
        {changed.length ? <>
          {incomplete ? <p className="history-notice">! Some fields had too many entries to compare completely.</p> : null}
          <ComparisonTable entry={entry} fields={changed} />
        </> : <p className="muted">No changed or added fields in this comparison.</p>}
        {carried.length ? <CarriedFields entry={entry} fields={carried} /> : null}
      </> : null}
    </details>
    </details>
  </article>;
}

export function ItemHistory({ detail }: { detail: Pick<ScopeItemDetail, "history" | "historyWindow" | "baselines" | "baselinesWindow"> }) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const historyNotice = historyWindowNotice(detail.historyWindow);
  const baselineNotice = baselinesWindowNotice(detail.baselinesWindow);
  return <>
    <section className="details-section"><h3 data-tour="history-read">Revision history &amp; change context</h3>
      <p className="detail-note">Each entry compares with the previous saved version of this item. Expand an entry to see what changed.</p>
      {historyNotice ? <p className="history-notice">! {historyNotice}</p> : null}
      {detail.history.length ? <><div className="history-actions"><button type="button" className="tool-button" onClick={() => setCollapsed(new Set())}>Expand all</button><button type="button" className="tool-button" onClick={() => setCollapsed(new Set(detail.history.map(entry => entry.revisionId)))}>Collapse all</button></div>{detail.history.map((entry, index) => <HistoryEntry entry={entry} newest={index === 0} key={entry.revisionId} expanded={!collapsed.has(entry.revisionId)} onExpanded={open => setCollapsed(current => {
        if (current.has(entry.revisionId) === !open) return current;
        const next = new Set(current); if (open) next.delete(entry.revisionId); else next.add(entry.revisionId); return next;
      })} />)}</>
        : <p className="muted">No saved history for this item yet.</p>}
    </section>
    <section className="details-section"><h3>Exact baseline membership</h3>
      {baselineNotice ? <p className="history-notice">! {baselineNotice}</p> : null}
      {detail.baselines.length ? detail.baselines.map(baseline => <div className="baseline-entry" key={baseline.id}>
        <strong>{baseline.name}</strong><p>{baseline.versionLabel ?? "Unlabelled"} · <SavedState sequence={baseline.sequence} /></p>
        <details><summary>Technical details</summary><p className="detail-note">Scope revision {baseline.scopeRevisionId}</p></details>
      </div>) : <p className="muted">This item is not in any saved baseline yet.</p>}
    </section>
  </>;
}
