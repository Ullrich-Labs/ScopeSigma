"use client";
import { LocalTimestamp } from "@/shared/local-timestamp";
import { useQuery } from "@tanstack/react-query";
import type { CalculatorTarget } from "./configured-calculator-editor";
import { RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import type { CalculatorCatalogue, CatalogueLookup, CatalogueModel } from "@/contracts/calculator-catalogue";
import { readWorkspace } from "@/features/scope/api";
import { StatePanel } from "@/features/scope/state-panel";
import { MessageBar } from "@/features/shell/message-bar";
import { ViewMessages, ViewStatus } from "@/features/shell/shell-slots";
import { countLabel } from "@/shared/display-text";
import { componentManifestRows, inputLabel, plainValue, roundingRows, schemaInputRows, wordLabel } from "./catalogue-presentation";

function TableRegion({ label, children, grid = false }: { label: string; children: ReactNode; grid?: boolean }) {
  return <div className="catalogue-table-scroll" role="region" aria-label={label} tabIndex={0} data-region={grid ? "grid" : undefined}>{children}</div>;
}
function EntryDisclosure({ lookup }: { lookup: CatalogueLookup }) {
  // Union input/output keys across every entry; never drop a key absent from the first row.
  const columns = (["inputJson", "outputJson"] as const).flatMap(source => [...new Set(lookup.entries.flatMap(entry => Object.keys(entry[source])))].map(key => ({ source, key })));
  return <details className="catalogue-entries"><summary>Show entries ({lookup.entries.length})<span className="sr-only"> · {lookup.name} · {lookup.version}</span></summary>
    <TableRegion label={`${lookup.name} ${lookup.version} entries`}><table className="detail-table"><caption className="sr-only">{lookup.name} · {lookup.version} entries</caption>
      <thead><tr>{columns.map(({ source, key }) => <th scope="col" key={`${source}/${key}`}>{inputLabel(key) === key ? wordLabel(key) : inputLabel(key)}<span className="sr-only"> · {source === "inputJson" ? "Input" : "Output"}</span></th>)}</tr></thead>
      <tbody>{lookup.entries.map(entry => <tr key={entry.key}>{columns.map(({ source, key }) => {
        const value = entry[source][key];
        return <td key={`${source}/${key}`} className={typeof value === "number" || typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value) ? "numeric" : ""}>{value === undefined ? "—" : plainValue(value)}</td>;
      })}</tr>)}</tbody></table></TableRegion>
    {!lookup.entries.length && <p>No entries.</p>}
  </details>;
}
/** Why a version is not offered, in plain words; never assume every unavailable version is historical. */
function notOfferedReason(model: CatalogueModel): string {
  return model.status === "DRAFT" ? "draft" : model.status === "RETIRED" ? "retired" : "not the maintained version";
}
function ModelDetails({ model, lookups }: { model: CatalogueModel; lookups: CatalogueLookup[] }) {
  const inputs = schemaInputRows(model.inputSchemaJson, model.familyKey);
  const manifest = componentManifestRows(model.componentManifestJson);
  const usedLookups = lookups.filter(lookup => model.lookupSetVersionIds.includes(lookup.id));
  return <section className="plan-card catalogue-details" aria-labelledby="catalogue-version-title">
    <div className="grid-toolbar"><h2 id="catalogue-version-title" className="plan-card__title">{model.name} · {model.version}</h2></div>
    <div className="catalogue-details__body">
      <dl className="catalogue-facts">
        <div><dt>State</dt><dd>{plainValue(model.status)}</dd></div>
        <div><dt>For new estimates</dt><dd>{model.offeredForNewEstimates ? "Offered" : `Not offered — ${notOfferedReason(model)}`}</dd></div>
        <div><dt>Published</dt><dd>{model.publishedAt ? <><LocalTimestamp iso={model.publishedAt} /> · {model.publishedBy ?? "Name not recorded"}</> : "Not published"}</dd></div>
        <div><dt>Used by</dt><dd>{countLabel(model.usedByCurrentEstimates, "current estimate", "current estimates")} in this project</dd></div>
      </dl>
      <details><summary>Technical details</summary><dl className="catalogue-facts"><div><dt>Implementation reference</dt><dd><code>{model.implementationReference}</code></dd></div></dl></details>
      {model.configuredDefinition ? <><p>{model.configuredDefinition.description}</p><p>Expected effort adds up (reference person-hours × quantity × matching factors) across components. Contingency is a separate percentage. Commercial buffer is 0.</p>
      <h2>Configured components</h2><TableRegion label="Configured component assumptions"><table className="detail-table"><thead><tr><th>Component</th><th>Reference person-hours</th><th>Quantity unit</th><th>Bounds</th></tr></thead><tbody>{model.configuredDefinition.components.map(c => <tr key={c.key}><th scope="row">{c.label}</th><td className="numeric">{c.referenceHours}</td><td>{c.unit}</td><td>{c.quantity.min}–{c.quantity.max}{c.quantity.integer ? " (whole counts)" : ""}</td></tr>)}</tbody></table></TableRegion>
      <h2>Applicable factors</h2>{model.configuredDefinition.factors.map(f => <p key={f.key}><strong>{f.label}:</strong> {f.options.map(o => `${o.label} ×${o.multiplier}`).join("; ")} · Applies to {f.componentKeys.map(key => model.configuredDefinition!.components.find(c => c.key === key)?.label ?? key).join(", ")}</p>)}<p>{model.configuredDefinition.examples.length} worked examples stored with this version.</p></> : null}
      <h2>Inputs</h2><TableRegion label="Calculator inputs"><table className="detail-table"><thead><tr><th scope="col">Input</th><th scope="col">Type</th><th scope="col">Required</th><th scope="col">Allowed values or range</th></tr></thead>
        <tbody>{inputs.map(row => <tr key={row.key}><th scope="row">{row.label}</th><td>{row.type}</td><td>{row.required ? "Yes" : "No"}</td><td>{row.allowed}</td></tr>)}</tbody></table></TableRegion>
      <h2>Output components</h2>{!manifest.complete && <p>See stored definition</p>}<TableRegion label="Calculator output components"><table className="detail-table"><thead><tr><th scope="col">Component</th><th scope="col">Measure</th><th scope="col">Allocation rule</th></tr></thead>
        <tbody>{manifest.components.map(component => <tr key={component.key}><th scope="row">{component.label}</th><td>{plainValue(component.metricCategory)}</td><td>{manifest.allocationTargets.find(target => target.key === component.key) ? plainValue(manifest.allocationTargets.find(target => target.key === component.key)!.policy) : "None"}</td></tr>)}</tbody></table></TableRegion>
      <p>Phase allocation applies to: {manifest.allocationTargets.map(target => `${target.label} (${plainValue(target.policy)})`).join(", ") || "None"}.</p>
      <h2>Rounding</h2><dl className="catalogue-rounding">{roundingRows(model.roundingManifestJson).map(row => <div key={row.label}><dt>{row.label}</dt><dd>{typeof row.value === "string" && /^[A-Z_0-9]+$/.test(row.value) && plainValue(row.value) === row.value ? <code>{row.value}</code> : plainValue(row.value)}</dd></div>)}</dl>
      <h2>Lookup tables used</h2>
      {model.lookupAssociationBasis && <p className="catalogue-caption">{model.lookupAssociationBasis}</p>}
      {usedLookups.length ? <ul className="catalogue-lookup-list">{usedLookups.map(lookup => <li key={lookup.id}><strong>{lookup.name}</strong> · {lookup.version} · {plainValue(lookup.status)} · {countLabel(lookup.entries.length, "entry", "entries")}<EntryDisclosure lookup={lookup} /></li>)}</ul> : <p>No reference tables.</p>}
      <details className="catalogue-stored"><summary>Stored definition (JSON)</summary><pre role="region" aria-label="Stored calculator definition JSON, scroll to read" tabIndex={0}>{JSON.stringify({ id: model.id, inputSchemaJson: model.inputSchemaJson, componentManifestJson: model.componentManifestJson, roundingManifestJson: model.roundingManifestJson, ...(model.configuredDefinition ? { configuredDefinitionJson: model.configuredDefinition } : {}) }, null, 2)}</pre></details>
    </div>
  </section>;
}
export function CalculatorsScreen({ projectId, selectedId, onSelect, editing = false, onAuthor }: { editing?: boolean; onAuthor?: (target: CalculatorTarget) => void; projectId: string; selectedId: string | null; onSelect: (id: string) => void }) {
  const query = useQuery({ queryKey: ["calculators", projectId], queryFn: ({ signal }) => readWorkspace<CalculatorCatalogue>(`/api/projects/${projectId}/calculators`, signal) });
  if (query.isPending) return <div role="status"><StatePanel headingLevel={1} title="Loading calculators…" message="Loading saved calculator versions." /></div>;
  if (query.isError) return <div role="alert"><StatePanel headingLevel={1} title="Calculators could not be loaded" message={query.error.message} retry={() => void query.refetch()} /></div>;
  const { models, lookups } = query.data;
  const selected = models.find(model => model.id === selectedId) ?? models.find(model => model.offeredForNewEstimates) ?? models[0];
  const offered = models.filter(model => model.offeredForNewEstimates).length;
  return <div className="plan-workspace catalogue-workspace">
    <h1 className="sr-only">Calculators</h1>
    <ViewMessages><MessageBar tone="info" role="note">{editing ? "Changes here apply to all projects. Once a calculator version is published, it cannot be changed." : "Read-only. Switch to Editing to create or edit a draft calculator. Published versions cannot be changed."}</MessageBar></ViewMessages>
    <ViewStatus>{countLabel(models.length, "calculator version", "calculator versions")} · {countLabel(lookups.length, "lookup version", "lookup versions")}</ViewStatus>
    <dl className="summary-bar plan-summary" aria-label="Calculator catalogue summary">{[["Versions", models.length], ["Offered for new estimates", offered], ["Not offered", models.length - offered], ["Lookup tables", lookups.length]].map(([label, count]) => <div className="summary-tile" key={label}><dt>{label}</dt><dd>{count}</dd></div>)}</dl>
    <div className="catalogue-columns">
      <section className="plan-card" aria-labelledby="catalogue-versions-title"><div className="grid-toolbar" data-region="toolbar"><h2 className="plan-card__title" id="catalogue-versions-title">Calculator versions</h2><div className="grid-toolbar__end">
        <button type="button" className="tool-button icon-button" aria-label="Refresh calculators" title="Refresh calculators" aria-disabled={query.isFetching} onClick={() => { if (!query.isFetching) void query.refetch(); }}><RefreshCw size={15} className={query.isFetching ? "spin" : ""} aria-hidden="true" /></button>
      </div></div>
      {editing && onAuthor ? <div className="editing-actions">
        <button type="button" className="tool-button" onClick={() => onAuthor({ kind: "calculator" })}>Create calculator</button>
        <button type="button" className="tool-button" onClick={() => onAuthor({ kind: "calculator", starter: true })}>Start PLC calculator</button>
        {selected?.configuredDefinition && selected.status !== "RETIRED" ? <button type="button" className="tool-button" onClick={() => onAuthor({ kind: "calculator", id: selected.id, newVersion: selected.status === "PUBLISHED" })}>{selected.status === "DRAFT" ? "Edit draft" : "New version"}</button> : null}
      </div> : null}
      {models.length ? <TableRegion label="Calculator versions table" grid><table className="detail-table catalogue-versions"><caption className="sr-only">Calculator versions</caption><thead><tr><th scope="col">Calculator</th><th scope="col">Version</th><th scope="col">State</th><th scope="col">New estimates</th><th scope="col" className="numeric" title="Current estimates in this project">Used here<span className="sr-only"> · Current estimates in this project</span></th><th scope="col" className="catalogue-col-published">Published</th></tr></thead>
        <tbody>{models.map(model => <tr key={model.id} className={model.id === selected?.id ? "is-selected" : ""}><th scope="row"><button type="button" className="catalogue-select" aria-pressed={model.id === selected?.id} aria-label={`${model.name} · ${model.version}`} onClick={() => onSelect(model.id)}>{model.name}</button></th><td>{model.version}</td><td>{plainValue(model.status)}</td><td>{model.offeredForNewEstimates ? "Offered" : <>Not offered<small>{notOfferedReason(model)}</small></>}</td><td className="numeric">{model.usedByCurrentEstimates}</td><td className="catalogue-col-published">{model.publishedAt?.slice(0, 10) ?? "Not published"}</td></tr>)}</tbody></table></TableRegion>
        : <StatePanel title="No calculator versions yet" message="Built-in calculators are added when a project is created." />}
      </section>
      {selected && <ModelDetails model={selected} lookups={lookups} />}
    </div>
    <section className="plan-card catalogue-lookups" aria-labelledby="catalogue-lookups-title"><div className="grid-toolbar"><h2 className="plan-card__title" id="catalogue-lookups-title">Lookup tables</h2></div>
      <TableRegion label="All lookup table versions"><table className="detail-table"><thead><tr><th scope="col">Name</th><th scope="col">Version</th><th scope="col">State</th><th scope="col">Entries</th><th scope="col">Used by calculators</th></tr></thead><tbody>{lookups.map(lookup => <tr key={lookup.id}><th scope="row">{lookup.name}</th><td>{lookup.version}</td><td>{plainValue(lookup.status)}</td><td><EntryDisclosure lookup={lookup} /></td><td>{models.filter(model => model.lookupSetVersionIds.includes(lookup.id)).map(model => `${model.name} · ${model.version}`).join(", ") || "None recorded"}</td></tr>)}</tbody></table></TableRegion>
      {!lookups.length && <p>No reference tables.</p>}
    </section>
  </div>;
}
