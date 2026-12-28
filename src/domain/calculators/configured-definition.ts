import { z } from "zod";
import { decimal } from "../decimal";

export const configuredEngine = "component-build-up-v1" as const;
const key = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "Use a key starting with a letter, then letters, digits or underscores (40 maximum).");
const label = z.string().trim().min(1).max(120);
const decimalPattern = /^\d{1,12}(?:\.\d{1,6})?$/;
const number = (maximum: string, minimum = "0") => z.string().regex(/^\d{1,12}(?:\.\d{1,6})?$/, "Use a non-negative decimal with up to six decimal places.")
  .refine(value => decimalPattern.test(value) && decimal(value).gte(minimum) && decimal(value).lte(maximum), { message: `Use a value between ${minimum} and ${maximum}.`, abort: true });
export const configuredInputsSchema = z.strictObject({
  components: z.record(key, z.strictObject({ enabled: z.boolean(), quantity: number("10000") })),
  factors: z.record(key, key), contingencyPercent: number("100"),
});
export const configuredDefinitionSchema = z.strictObject({
  engine: z.literal(configuredEngine), name: label,
  description: z.string().max(1000), contingencyDefault: number("100"),
  components: z.array(z.strictObject({ key, label, unit: label, referenceHours: number("10000"),
    quantity: z.strictObject({ min: number("10000"), max: number("10000"), default: number("10000"), integer: z.boolean() }), defaultEnabled: z.boolean() })).min(1).max(20),
  factors: z.array(z.strictObject({ key, label, componentKeys: z.array(key).min(1).max(20), defaultOption: key,
    options: z.array(z.strictObject({ key, label, multiplier: number("3", "0.1") })).min(1).max(5) })).max(4),
  examples: z.array(z.strictObject({ name: label, inputs: configuredInputsSchema,
    expected: z.strictObject({ components: z.record(key, number("999999999999.999999")), expectedEffortHours: number("999999999999.999999"), contingencyHours: number("999999999999.999999") }) })).max(10),
}).superRefine((definition, ctx) => {
  const problem = (message: string) => ctx.addIssue({ code: "custom", message });
  const unique = (keys: string[]) => new Set(keys).size === keys.length;
  const componentKeys = definition.components.map(c => c.key);
  if (!unique(componentKeys) || componentKeys.includes("contingency") || componentKeys.includes("expected_total")) problem("Component keys must be unique and cannot be contingency or expected_total.");
  if (!unique(definition.factors.map(f => f.key))) problem("Factor keys must be unique.");
  for (const c of definition.components) {
    if (![c.quantity.min, c.quantity.max, c.quantity.default].every(v => decimalPattern.test(v))) continue;
    if (decimal(c.quantity.min).gt(c.quantity.max) || decimal(c.quantity.default).lt(c.quantity.min) || decimal(c.quantity.default).gt(c.quantity.max)
      || c.quantity.integer && [c.quantity.min, c.quantity.max, c.quantity.default].some(v => !decimal(v).isInteger())) problem(`${c.label}: use consistent bounds/default and whole counts for an integer unit.`);
  }
  for (const f of definition.factors) {
    if (!unique(f.options.map(o => o.key)) || !f.options.some(o => o.key === f.defaultOption)
      || !unique(f.componentKeys) || f.componentKeys.some(key => !componentKeys.includes(key))) problem(`${f.label}: choose unique options, a declared default and valid component applicability.`);
  }
});
export type ConfiguredDefinition = z.infer<typeof configuredDefinitionSchema>;
export type ConfiguredInputs = z.infer<typeof configuredInputsSchema>;
export function parseConfiguredDefinition(input: unknown): ConfiguredDefinition { return configuredDefinitionSchema.parse(input); }
export function defaultConfiguredInputs(definition: ConfiguredDefinition): ConfiguredInputs {
  return { components: Object.fromEntries(definition.components.map(c => [c.key, { enabled: c.defaultEnabled, quantity: c.quantity.default }])),
    factors: Object.fromEntries(definition.factors.map(f => [f.key, f.defaultOption])), contingencyPercent: definition.contingencyDefault };
}
export function configuredManifests(definition: ConfiguredDefinition, familyKey: string) {
  return {
    inputSchemaJson: { engine: configuredEngine, components: definition.components, factors: definition.factors, contingencyPercent: { unit: "%", minimum: "0", maximum: "100" } },
    componentManifestJson: { components: [...definition.components.map(c => ({ key: `${familyKey}/${c.key}`, label: c.label, metricCategory: "EXPECTED" as const })),
      { key: `${familyKey}/contingency`, label: "Contingency", metricCategory: "CONTINGENCY" as const }],
      allocationTargets: [{ key: `${familyKey}/expected_total`, label: "Expected effort total", metricCategory: "EXPECTED" as const, policy: "OPTIONAL" as const }] },
    roundingManifestJson: { arithmetic: "DECIMAL_EXACT", storage: { scale: 6, mode: "HALF_UP" }, expected: "SUM_STORED_COMPONENTS", contingency: "ROUND_EXPECTED_TIMES_PERCENT_ONCE" },
    implementationReference: `configured/${configuredEngine}`,
  };
}
