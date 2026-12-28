"use client";
import type { ConfiguredDefinition, ConfiguredInputs } from "@/domain/calculators/configured-definition";
import { defaultConfiguredInputs } from "@/domain/calculators/configured-definition";
import { Field } from "@/features/editing/editor-modal";

export function ConfiguredCalculatorInputs({ definition, values, onChange }: { definition: ConfiguredDefinition; values: Record<string, unknown>; onChange: (value: ConfiguredInputs) => void }) {
  const defaults = defaultConfiguredInputs(definition);
  const input = { ...defaults, ...values } as ConfiguredInputs;
  const setComponent = (key: string, patch: Partial<ConfiguredInputs["components"][string]>) => onChange({ ...input, components: { ...input.components, [key]: { ...defaults.components[key]!, ...input.components?.[key], ...patch } } });
  return <>
    <p className="editing-notice">Each component calculates reference hours × quantity × matching factors. Expected effort and contingency are kept separate, and commercial buffer is 0.</p>
    <div className="editing-form-grid">{definition.components.map(c => <fieldset key={c.key} className="editing-fields-reset"><legend>{c.label}</legend>
      <label className="editing-check"><input type="checkbox" checked={input.components?.[c.key]?.enabled ?? c.defaultEnabled} onChange={e => setComponent(c.key, { enabled: e.target.checked })} />Include {c.label}</label>
      <Field label={`${c.label} quantity`} help={`${c.unit} · ${c.quantity.min}–${c.quantity.max}${c.quantity.integer ? ", whole counts" : ""}; reference ${c.referenceHours} person-hours per unit.`}>
        <input inputMode="decimal" required value={input.components?.[c.key]?.quantity ?? c.quantity.default} onChange={e => setComponent(c.key, { quantity: e.target.value })} /></Field>
    </fieldset>)}
    {definition.factors.map(f => <Field key={f.key} label={f.label} help={`Applies to: ${f.componentKeys.map(key => definition.components.find(c => c.key === key)?.label ?? key).join(", ")}.`}>
      <select required value={input.factors?.[f.key] ?? f.defaultOption} onChange={e => onChange({ ...input, factors: { ...input.factors, [f.key]: e.target.value } })}>{f.options.map(o => <option key={o.key} value={o.key}>{o.label} (×{o.multiplier})</option>)}</select></Field>)}
    <Field label="Contingency (%)" help="Enter 0 to 100%. Applied once to the total expected effort."><input inputMode="decimal" required value={input.contingencyPercent} onChange={e => onChange({ ...input, contingencyPercent: e.target.value })} /></Field></div>
  </>;
}
