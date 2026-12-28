"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ConfiguredCalculatorRecord, ConfiguredCommand } from "@/contracts/configured-calculators";
import { configuredEngine, defaultConfiguredInputs, type ConfiguredDefinition } from "@/domain/calculators/configured-definition";
import { plcCustomerRequest } from "@/domain/calculators/plc-customer-request";
import { browserActorHeaders, getWriteActorKey } from "@/features/attribution/browser-actor";
import { EditingRequestError } from "@/features/editing/api";
import { EditorModal, EditSection, Field } from "@/features/editing/editor-modal";
import { useWorkspaceSaveCompletion, useEditorReport, useEditorSaveGate } from "@/features/editing/editor-session";
import { markNavigationFormSaved } from "@/features/editing/navigation-forms";
import { ConfiguredCalculatorInputs } from "./configured-calculator-inputs";

export interface CalculatorTarget { kind: "calculator"; id?: string; starter?: boolean; newVersion?: boolean }
const emptyDefinition = (): ConfiguredDefinition => ({ engine: configuredEngine, name: "New calculator", description: "", contingencyDefault: "10",
  components: [{ key: "work", label: "Work", unit: "work item", referenceHours: "1", quantity: { min: "0", max: "100", default: "1", integer: true }, defaultEnabled: true }], factors: [], examples: [] });
async function loadCalculator(id: string): Promise<ConfiguredCalculatorRecord> {
  const response = await fetch(`/api/calculators/${id}`, { cache: "no-store" }), value = await response.json();
  if (!response.ok) throw new Error(value.error?.message ?? "Calculator could not be loaded.");
  return value;
}
type Props = { target: CalculatorTarget; onClose: () => void; onSaved: (record: ConfiguredCalculatorRecord) => void; registerReload: (reload: (() => Promise<unknown>) | null) => void };
export function ConfiguredCalculatorEditor(props: Props) {
  const query = useQuery({ queryKey: ["configured-calculator", props.target.id], enabled: !!props.target.id, refetchOnMount: "always", refetchOnWindowFocus: false, queryFn: () => loadCalculator(props.target.id!) });
  if (props.target.id && (!query.isFetchedAfterMount || !query.data || query.isError)) return <EditorModal title="Load calculator" onClose={props.onClose}><p role={query.isError ? "alert" : "status"}>{query.isError ? query.error.message : "Loading calculator…"}</p>{query.isError ? <button type="button" className="tool-button" onClick={() => void query.refetch()}>Retry</button> : null}</EditorModal>;
  return <CalculatorForm {...props} initial={query.data} />;
}
function CalculatorForm({ target, initial, onClose, onSaved, registerReload }: Props & { initial?: ConfiguredCalculatorRecord }) {
  const [saved, setSaved] = useState<ConfiguredCalculatorRecord | null>(initial && !target.newVersion ? initial : null);
  const [initialDraft] = useState(() => ({
    definition: structuredClone(initial?.definition ?? (target.starter ? plcCustomerRequest : emptyDefinition())),
    version: target.newVersion && initial ? (/^\d+$/.test(initial.version) ? String(Number(initial.version) + 1) : "next") : initial?.version ?? "1",
  }));
  const [definition, setDefinition] = useState(initialDraft.definition);
  const [version, setVersion] = useState(initialDraft.version);
  const resumeAfterSave = useWorkspaceSaveCompletion();
  const fields = useRef<HTMLFieldSetElement>(null);
  const [busy, setBusy] = useState(false), [uncertain, setUncertain] = useState(false), [error, setError] = useState<string | null>(null);
  const gate = useEditorSaveGate();
  const queryClient = useQueryClient();
  const attempt = useRef<{ command: ConfiguredCommand; actorKey: string | null; headers: Record<string,string> } | null>(null);
  const pending = useRef(false);
  const active = useRef(true); useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const base = saved ?? initialDraft;
  const dirty = version !== base.version || JSON.stringify(definition) !== JSON.stringify(base.definition);
  useLayoutEffect(() => {
    if (saved) markNavigationFormSaved(fields.current);
  }, [saved]);
  const locked = busy || uncertain || gate.readOnly || saved?.status === "PUBLISHED";
  const perform = async (sent: NonNullable<typeof attempt.current>) => {
    if (pending.current || gate.readOnly || sent.actorKey !== getWriteActorKey()) throw new Error("Your name changed, so nothing was sent under the new name. Your draft is still shown here so you can copy it.");
    pending.current = true; setBusy(true); setError(null);
    try {
      const response = await fetch("/api/calculators", { method: "POST", headers: { "Content-Type": "application/json", ...sent.headers }, body: JSON.stringify(sent.command) });
      const value = await response.json();
      if (!response.ok) throw new EditingRequestError(response.status, value.error);
      queryClient.setQueryData(["configured-calculator", value.id], value);
      if (active.current) {
        setSaved(value); setDefinition(value.definition); setVersion(value.version); setUncertain(false); attempt.current = null;
        if (sent.command.action !== "validate") resumeAfterSave?.();
        onSaved(value);
      }
      return value;
    } catch (failure) {
      if (active.current) {
        // A server error may follow a committed transaction whose acknowledgement
        // was lost. Keep its request and attribution for an idempotent retry too.
        setUncertain(!(failure instanceof EditingRequestError) || failure.status >= 500 || failure.failure.retryable === true);
        const detail = failure instanceof EditingRequestError ? failure.failure.details?.issues : undefined;
        setError((failure instanceof Error ? failure.message : "Operation failed.") + (Array.isArray(detail) ? " " + detail.map(i => typeof i === "string" ? i : i.message).join(" ") : ""));
      }
      throw failure;
    } finally { pending.current = false; if (active.current) setBusy(false); }
  };
  const retry = () => { if (attempt.current) void perform(attempt.current).catch(() => {}); };
  useEditorReport({ dirty, busy, busyReason: "Saving calculator…", uncertain, retry: uncertain && !gate.readOnly ? retry : undefined });
  useEffect(() => { registerReload(async () => {
    // Inspection must remain read-only even when the original actor is gone.
    // A lost create response has no model ID yet; discover it by its receipt.
    let record: ConfiguredCalculatorRecord;
    if (saved) record = await loadCalculator(saved.id);
    else if (attempt.current) {
      const response = await fetch(`/api/calculators?requestId=${encodeURIComponent(attempt.current.command.requestId)}`, { cache: "no-store" });
      const value = await response.json();
      if (!response.ok) throw new Error(value.error?.message ?? "Calculator result could not be checked.");
      if (!value) throw new Error("No saved change shows up yet, though it may still be finishing. Check again, or retry using your original name.");
      record = value;
    } else throw new Error("This calculator has not been saved.");
    queryClient.setQueryData(["configured-calculator", record.id], record);
    if (active.current) { setSaved(record); setDefinition(record.definition); setVersion(record.version); }
    return record;
  }); return () => registerReload(null); });
  const send = (action: "save" | "validate" | "publish") => {
    if (pending.current || locked || (action !== "save" && (!saved || dirty))) return;
    const command: ConfiguredCommand = !saved
      ? { action: "create", requestId: crypto.randomUUID(), version, definition, ...(target.newVersion && initial ? { familyId: initial.familyId } : {}) }
      : action === "save" ? { action, requestId: crypto.randomUUID(), id: saved.id, expectedRevision: saved.draftRevision, definition }
      : { action, requestId: crypto.randomUUID(), id: saved.id, expectedRevision: saved.draftRevision };
    const sent = { command, actorKey: getWriteActorKey(), headers: browserActorHeaders() }; attempt.current = sent;
    void perform(sent).catch(() => {});
  };
  const update = <K extends keyof ConfiguredDefinition>(key: K, value: ConfiguredDefinition[K]) => setDefinition(d => ({ ...d, [key]: value }));
  const component = (index: number, patch: Partial<ConfiguredDefinition["components"][number]>) => setDefinition(d => {
    const old = d.components[index]!.key, key = patch.key ?? old;
    const rename = <T,>(rows: Record<string, T>) => Object.fromEntries(Object.entries(rows).map(([k, v]) => [k === old ? key : k, v]));
    return { ...d, components: d.components.map((c, i) => i === index ? { ...c, ...patch } : c),
      factors: old === key ? d.factors : d.factors.map(f => ({ ...f, componentKeys: f.componentKeys.map(k => k === old ? key : k) })),
      examples: old === key ? d.examples : d.examples.map(e => ({ ...e, inputs: { ...e.inputs, components: rename(e.inputs.components) }, expected: { ...e.expected, components: rename(e.expected.components) } })) };
  });
  const factor = (index: number, patch: Partial<ConfiguredDefinition["factors"][number]>) => setDefinition(d => {
    const old = d.factors[index]!, options = patch.options ?? old.options;
    const choice = (value: string) => {
      if (options.some(o => o.key === value)) return value;
      const position = old.options.findIndex(o => o.key === value);
      return options.length === old.options.length && position >= 0 ? options[position]!.key : options[0]!.key;
    };
    const next = { ...old, ...patch, defaultOption: patch.defaultOption ?? choice(old.defaultOption) };
    return { ...d, factors: d.factors.map((f, i) => i === index ? next : f), examples: d.examples.map(e => ({ ...e,
      inputs: { ...e.inputs, factors: Object.fromEntries(Object.entries(e.inputs.factors).map(([key, value]) => key === old.key ? [next.key, choice(value)] : [key, value])) } })) };
  });
  const example = (index: number, patch: Partial<ConfiguredDefinition["examples"][number]>) => update("examples", definition.examples.map((e, i) => i === index ? { ...e, ...patch } : e));
  return <EditorModal title={saved ? "Edit calculator draft" : "Create calculator"} eyebrow="Installation-wide calculator" dirty={dirty} busy={busy} onClose={onClose} cancelLabel={saved?.status === "PUBLISHED" ? "Close" : "Cancel"}
    footerNote={saved ? `${saved.status === "PUBLISHED" ? "Published (locked)" : "Draft"} · Last action by ${saved.lastActorName}` : "Available to every project once published."}
    secondaryActions={saved?.status === "PUBLISHED" ? null : <><button type="button" className="tool-button" disabled={locked || !saved || dirty} onClick={() => send("validate")}>Validate</button><button type="button" className="tool-button" disabled={locked || !saved || dirty} onClick={() => send("publish")}>Publish</button></>}
    primaryAction={saved?.status === "PUBLISHED" ? null : <button data-editor-primary="" aria-keyshortcuts="Enter" title="Save draft (Enter)" type="button" className="tool-button primary-action" disabled={locked || (!!saved && !dirty)} onClick={() => send("save")}>Save draft</button>}>
    {saved?.status === "DRAFT" && <details><summary>Technical details</summary><p className="detail-note">Draft revision {saved.draftRevision}</p></details>}
    {error ? <p className="editing-error" role="alert">{error}</p> : null}
    {uncertain ? <p role="alert">It is not clear whether this action went through. <button type="button" className="tool-button" disabled={busy || gate.readOnly} onClick={retry}>Retry same operation</button></p> : null}
    {saved?.validation ? <div role={saved.validation.valid ? "status" : "alert"} className="editing-notice">{saved.validation.valid ? `Validation passed: ${saved.validation.examplesChecked} examples.` : "Validation failed."}{saved.validation.issues.length ? <ul>{saved.validation.issues.map((issue, i) => <li key={i}>{issue}</li>)}</ul> : null}</div> : null}
    {dirty && saved ? <p className="editing-notice">Save your draft before validating or publishing. Earlier validation results do not cover unsaved edits.</p> : null}
    <fieldset ref={fields} disabled={locked} className="editing-fields-reset">
      <EditSection title="Method" note="Add up components multiplied by factors, with no custom formulas or code. Reference hours are starting assumptions, not benchmarks. Use a dot (.) for decimals, up to 6 decimal places."><div className="editing-form-grid">
        <Field label="Calculator name"><input autoFocus required maxLength={120} value={definition.name} onChange={e => update("name", e.target.value)} /></Field>
        <Field label="Version"><input required maxLength={40} disabled={!!saved} value={version} onChange={e => setVersion(e.target.value)} /></Field>
        <Field label="Description" wide><textarea maxLength={1000} value={definition.description} onChange={e => update("description", e.target.value)} /></Field>
        <Field label="Default contingency (%)"><input required value={definition.contingencyDefault} onChange={e => update("contingencyDefault", e.target.value)} /></Field>
      </div></EditSection>
      <EditSection title="Components" note="Add 1 to 20 components. Reference hours and quantities must be between 0 and 10,000. Component keys cannot change once published.">
        {definition.components.map((c, i) => <fieldset key={i}><legend>Component {i + 1}</legend><div className="editing-form-grid">
          <Field label={`Component ${i + 1} key`}><input required value={c.key} onChange={e => component(i, { key: e.target.value })} /></Field>
          <Field label={`Component ${i + 1} label`}><input required value={c.label} onChange={e => component(i, { label: e.target.value })} /></Field>
          <Field label={`${c.label} unit`}><input required value={c.unit} onChange={e => component(i, { unit: e.target.value })} /></Field>
          <Field label={`${c.label} reference hours`}><input required inputMode="decimal" value={c.referenceHours} onChange={e => component(i, { referenceHours: e.target.value })} /></Field>
          {(["min", "max", "default"] as const).map(key => <Field key={key} label={`${c.label} quantity ${key}`}><input required inputMode="decimal" value={c.quantity[key]} onChange={e => component(i, { quantity: { ...c.quantity, [key]: e.target.value } })} /></Field>)}
          <label className="editing-check"><input type="checkbox" checked={c.quantity.integer} onChange={e => component(i, { quantity: { ...c.quantity, integer: e.target.checked } })} />Whole counts for {c.label}</label>
          <label className="editing-check"><input type="checkbox" checked={c.defaultEnabled} onChange={e => component(i, { defaultEnabled: e.target.checked })} />Include {c.label} by default</label>
        </div><button type="button" className="tool-button" disabled={definition.components.length === 1} onClick={() => update("components", definition.components.filter((_, index) => i !== index))}>Remove component {i + 1}</button></fieldset>)}
        <button type="button" className="tool-button" disabled={definition.components.length >= 20} onClick={() => update("components", [...definition.components, { key: `component_${definition.components.length + 1}`, label: "New component", unit: "item", referenceHours: "1", quantity: { min: "0", max: "100", default: "1", integer: true }, defaultEnabled: true }])}>Add component</button>
      </EditSection>
      <EditSection title="Factors" note="Add up to 4 factor groups, each with 1 to 5 options (multipliers from 0.1 to 3). Tick which components each factor applies to.">
        {definition.factors.map((f, i) => <fieldset key={i}><legend>Factor {i + 1}</legend><div className="editing-form-grid">
          <Field label={`Factor ${i + 1} key`}><input required value={f.key} onChange={e => factor(i, { key: e.target.value })} /></Field><Field label={`Factor ${i + 1} label`}><input required value={f.label} onChange={e => factor(i, { label: e.target.value })} /></Field>
          <Field label={`${f.label} default option`}><select value={f.defaultOption} onChange={e => factor(i, { defaultOption: e.target.value })}>{f.options.map((o, index) => <option key={index} value={o.key}>{o.label}</option>)}</select></Field>
        </div><fieldset><legend>{f.label} applies to</legend>{definition.components.map((c, index) => <label className="editing-check" key={index}><input type="checkbox" checked={f.componentKeys.includes(c.key)} onChange={e => factor(i, { componentKeys: e.target.checked ? [...f.componentKeys, c.key] : f.componentKeys.filter(key => key !== c.key) })} />{c.label}</label>)}</fieldset>
        {f.options.map((o, index) => <fieldset key={index}><legend>Option {index + 1}</legend><div className="editing-form-grid">{(["key", "label", "multiplier"] as const).map(key => <Field key={key} label={`${f.label} option ${index + 1} ${key}`}><input required value={o[key]} onChange={e => factor(i, { options: f.options.map((option, n) => n === index ? { ...option, [key]: e.target.value } : option) })} /></Field>)}</div><button type="button" className="tool-button" disabled={f.options.length === 1} onClick={() => factor(i, { options: f.options.filter((_, n) => n !== index) })}>Remove option {index + 1}</button></fieldset>)}
        <button type="button" className="tool-button" disabled={f.options.length >= 5} onClick={() => factor(i, { options: [...f.options, { key: `option_${f.options.length + 1}`, label: "New option", multiplier: "1" }] })}>Add option to {f.label}</button>
        <button type="button" className="tool-button" onClick={() => update("factors", definition.factors.filter((_, n) => n !== i))}>Remove factor {i + 1}</button></fieldset>)}
        <button type="button" className="tool-button" disabled={definition.factors.length >= 4} onClick={() => update("factors", [...definition.factors, { key: `factor_${definition.factors.length + 1}`, label: "New factor", componentKeys: [definition.components[0]!.key], defaultOption: "standard", options: [{ key: "standard", label: "Standard", multiplier: "1" }] }])}>Add factor</button>
      </EditSection>
      <EditSection title="Worked examples" note="Add at least 2 worked examples before publishing. Type the hours you expect by hand so validation can check the calculator against them. If you rename keys or change rows, reset the example inputs and update your expected numbers.">
        {definition.examples.map((e, i) => <details key={i}><summary>Example {i + 1}: {e.name}</summary>
          <Field label={`Example ${i + 1} name`}><input required value={e.name} onChange={event => example(i, { name: event.target.value })} /></Field>
          <button type="button" className="tool-button" onClick={() => example(i, { inputs: defaultConfiguredInputs(definition), expected: { ...e.expected, components: Object.fromEntries(definition.components.map(c => [c.key, e.expected.components[c.key] ?? "0"])) } })}>Reset example {i + 1} inputs</button>
          <ConfiguredCalculatorInputs definition={definition} values={e.inputs} onChange={inputs => example(i, { inputs })} />
          <div className="editing-form-grid">{definition.components.map((c, index) => <Field key={index} label={`${c.label} expected hours`}><input required inputMode="decimal" value={e.expected.components[c.key] ?? ""} onChange={event => example(i, { expected: { ...e.expected, components: { ...e.expected.components, [c.key]: event.target.value } } })} /></Field>)}
          <Field label="Expected total hours"><input required inputMode="decimal" value={e.expected.expectedEffortHours} onChange={event => example(i, { expected: { ...e.expected, expectedEffortHours: event.target.value } })} /></Field>
          <Field label="Expected contingency hours"><input required inputMode="decimal" value={e.expected.contingencyHours} onChange={event => example(i, { expected: { ...e.expected, contingencyHours: event.target.value } })} /></Field></div>
          <button type="button" className="tool-button" onClick={() => update("examples", definition.examples.filter((_, n) => n !== i))}>Remove example {i + 1}</button>
        </details>)}
        <button type="button" className="tool-button" disabled={definition.examples.length >= 10} onClick={() => update("examples", [...definition.examples, { name: `Example ${definition.examples.length + 1}`, inputs: defaultConfiguredInputs(definition), expected: { components: Object.fromEntries(definition.components.map(c => [c.key, "0"])), expectedEffortHours: "0", contingencyHours: "0" } }])}>Add worked example</button>
      </EditSection>
    </fieldset>
  </EditorModal>;
}
