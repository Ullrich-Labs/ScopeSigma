import { useId } from "react";
import { serviceComplexities } from "@/domain/calculators/versions/261202-v1/service";
import { calculatorInputLabels } from "@/shared/calculator-input-labels";
import { commercialModeLabel } from "@/shared/plain-language";
import { EditSection, Field } from "./editor-modal";
import { NumericInput } from "./numeric-input";

type Values = Record<string, unknown>;
interface Props {
  familyKey: "service" | "admin_duration";
  values: Values;
  preservedValues?: Values;
  onChange: (values: Values) => void;
  autoFocusFirst: boolean;
}

const complexityLabels: Record<(typeof serviceComplexities)[number], string> = { HIGH: "High", MEDIUM: "Medium", LOW: "Low" };
const text = (value: unknown) => value == null ? "" : String(value);
const rateText = (value: string) => value === "" ? null : value;

export function blankAdr108Inputs(familyKey: "service" | "admin_duration"): Values {
  const commercial = { commercialMode: "EFFORT_DRIVEN", commercialBufferRate: null };
  return familyKey === "service"
    ? { baseHours: "", complexity: "MEDIUM", experienced: true, fteCount: "1", machineTimeNeeded: false, ...commercial }
    : { hoursPerWeek: "", durationWorkingDays: "", fteCount: "1", shareRatio: "1", ...commercial };
}

/** Inputs for the Service and Admin duration calculators (ADR-108). */
export function Adr108CalculatorInputs({ familyKey, values, preservedValues, onChange, autoFocusFirst }: Props) {
  const formatNote = useId();
  const set = (key: string, value: unknown) => onChange({ ...values, [key]: value });
  const preserved = (key: string) => preservedValues ? text(preservedValues[key]) : undefined;
  const decimalField = (key: "baseHours" | "fteCount" | "hoursPerWeek" | "durationWorkingDays", help: string, first = false) =>
    <Field width="hours" path={["inputsJson", key]} label={calculatorInputLabels[key]} help={help}>
      <NumericInput data-autofocus={first && autoFocusFirst ? "" : undefined} required aria-describedby={formatNote}
        maxIntegerDigits={key === "baseHours" ? 6 : key === "durationWorkingDays" ? 5 : 3}
        preservedValue={preserved(key)} value={text(values[key])} onValueChange={value => set(key, value)} />
    </Field>;
  const service = familyKey === "service";
  return <EditSection title="Calculation inputs" noteId={formatNote}
    note="Use digits and a dot (.) for decimals, with up to 6 decimal places. Percentages take up to 2 decimal places (the % sign is added for you).">
    <div className="editing-form-grid">
      {service ? <>
        {decimalField("baseHours", "Hours for 1 experienced person at Medium complexity, before applying the complexity factor and FTE count (0 to 100,000).", true)}
        <Field width="select-md" path={["inputsJson", "complexity"]} label={calculatorInputLabels.complexity}
          help="Combined with Experienced team to set the multiplier: High 1.4 / 1.2, Medium 1.2 / 1.0, Low 1.1 / 0.8 (not experienced / experienced).">
          <select value={text(values.complexity)} onChange={event => set("complexity", event.target.value)}>
            {serviceComplexities.map(level => <option key={level} value={level}>{complexityLabels[level]}</option>)}
          </select>
        </Field>
        <Field width="select-md" path={["inputsJson", "experienced"]} label={calculatorInputLabels.experienced} help="Experienced teams use the lower multiplier for each complexity level.">
          <select value={values.experienced === false ? "no" : "yes"} onChange={event => set("experienced", event.target.value === "yes")}>
            <option value="yes">Yes</option><option value="no">No</option>
          </select>
        </Field>
        {decimalField("fteCount", "Number of people working on this package at the same time (above 0, up to 100).")}
        <Field width="select-md" path={["inputsJson", "machineTimeNeeded"]} label={calculatorInputLabels.machineTimeNeeded}
          help="For reference only. Shows machine hours (base hours × factor × (1 + buffer rate)) in the calculation details. It does not change effort.">
          <select value={values.machineTimeNeeded === true ? "yes" : "no"} onChange={event => set("machineTimeNeeded", event.target.value === "yes")}>
            <option value="yes">Yes</option><option value="no">No</option>
          </select>
        </Field>
      </> : <>
        {decimalField("hoursPerWeek", "Hours per week for 1 full-time person on this task (0 to 168).", true)}
        {decimalField("durationWorkingDays", "Number of working days this task runs across (0 to 10,000).")}
        {decimalField("fteCount", "Number of people doing this task (above 0, up to 100).")}
        <Field width="percent" path={["inputsJson", "shareRatio"]} label={calculatorInputLabels.shareRatio}
          help="Percentage of that duration when this task is active (0% to 100%).">
          <NumericInput required aria-describedby={formatNote} percentage maxIntegerDigits={3} maxDecimals={2}
            preservedValue={preserved("shareRatio")} value={text(values.shareRatio)} onValueChange={value => set("shareRatio", value)} />
        </Field>
      </>}
      <Field width="select-md" path={["inputsJson", "commercialMode"]} label={calculatorInputLabels.commercialMode}
        help="The buffer option adds a percentage of expected effort as commercial buffer. The no-buffer option adds none. Expected effort stays the same either way.">
        <select value={text(values.commercialMode)} onChange={event => set("commercialMode", event.target.value)}>
          <option value="EFFORT_DRIVEN">{commercialModeLabel("EFFORT_DRIVEN", familyKey)}</option>
          <option value="FIXED">{commercialModeLabel("FIXED", familyKey)}</option>
        </select>
      </Field>
      {values.commercialMode === "FIXED" ? <Field width="percent" path={["inputsJson", "commercialBufferRate"]} helpKey="commercialBufferRate" label={calculatorInputLabels.commercialBufferRate}
        help="Enter 20 to add 20% of expected effort as commercial buffer. 0 adds no buffer.">
        <NumericInput aria-describedby={formatNote} percentage maxIntegerDigits={3} maxDecimals={2} required
          preservedValue={preserved("commercialBufferRate")} value={text(values.commercialBufferRate)} onValueChange={value => set("commercialBufferRate", rateText(value))} />
      </Field> : null}
    </div>
  </EditSection>;
}
