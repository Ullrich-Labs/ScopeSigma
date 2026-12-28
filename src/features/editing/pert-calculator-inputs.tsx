import { useId } from "react";
import { PERT_MAX_LINES, pertConfidenceLevels, type PertLine } from "@/domain/calculators/versions/261124-v1/pert";
import { calculatorInputLabels } from "@/shared/calculator-input-labels";
import { EditSection, Field, ValidationGroup, focusAfterRowRemoval } from "./editor-modal";
import { useEditorRowKeys } from "./editor-row-keys";
import { NumericInput } from "./numeric-input";

const hourFields = ["optimisticHours", "mostLikelyHours", "pessimisticHours"] as const;
const confidenceLabels = {
  P50: "P50 – even chance",
  P80: "P80 – likely (default)",
  P90: "P90 – safe",
};

export function blankPertLine(): PertLine {
  return { label: "", optimisticHours: "", mostLikelyHours: "", pessimisticHours: "" };
}

export function PertCalculatorInputs({ values, onChange, autoFocusFirst }: {
  values: Record<string, unknown>;
  onChange: (values: Record<string, unknown>) => void;
  autoFocusFirst: boolean;
}) {
  const lines = values.lines as PertLine[];
  const rowKeys = useEditorRowKeys(lines.length);
  const formatNote = useId();
  const setLines = (next: PertLine[]) => onChange({ ...values, lines: next });
  const updateLine = (index: number, patch: Partial<PertLine>) => setLines(lines.map((line, position) =>
    position === index ? { ...line, ...patch } : line));
  return <EditSection title="Calculation inputs" noteId={formatNote}
    note="Enter 1–20 lines. Hours can have up to six decimal places and must be between 0 and 100,000. Put each most likely value between its optimistic and pessimistic values.">
    <div className="editing-form-grid">
      <Field label={calculatorInputLabels.confidenceLevel} path={["inputsJson", "confidenceLevel"]} width="select-md"
        help="P50, P80 and P90 mean an estimated 50%, 80% or 90% chance the work fits within the hours. A wider gap between optimistic and pessimistic hours adds more contingency at P80 and P90. For one line with 6, 9 and 12 hours, P50 adds 0 h, P80 adds about 0.84 h and P90 adds about 1.28 h.">
        <select value={String(values.confidenceLevel)} onChange={event => onChange({ ...values, confidenceLevel: event.target.value })}>
          {pertConfidenceLevels.map(level => <option key={level} value={level}>{confidenceLabels[level]}</option>)}
        </select>
      </Field>
    </div>
    <ValidationGroup label="Estimate lines" path={["inputsJson", "lines"]}>
      {lines.map((line, index) => <fieldset className="pert-estimate-line" key={rowKeys.keys[index]}>
        <legend>Line {index + 1}</legend>
        <ValidationGroup label={`Line ${index + 1}`} path={["inputsJson", "lines", index]}>
          <div className="editing-form-grid">
            <Field label={`Line ${index + 1} label`} path={["inputsJson", "lines", index, "label"]} wide
              help="Give this line a short name, such as “Drive tuning”. It appears in the calculation breakdown.">
              <input required maxLength={200} data-autofocus={autoFocusFirst && index === 0 ? "" : undefined}
                value={line.label} onChange={event => updateLine(index, { label: event.target.value })} />
            </Field>
            {hourFields.map(key => <Field key={key} label={`Line ${index + 1} ${calculatorInputLabels[key].toLowerCase()}`} path={["inputsJson", "lines", index, key]} width="hours">
              <NumericInput required aria-describedby={formatNote} maxIntegerDigits={6} value={line[key]}
                onValueChange={hours => updateLine(index, { [key]: hours })} />
            </Field>)}
          </div>
          <div className="editing-actions">
            <button type="button" className="tool-button" disabled={lines.length === 1} onClick={event => {
              focusAfterRowRemoval(event.currentTarget, ".pert-estimate-line", index);
              rowKeys.remove(index);
              setLines(lines.filter((_, position) => position !== index));
            }}>Remove line {index + 1}</button>
          </div>
        </ValidationGroup>
      </fieldset>)}
    </ValidationGroup>
    <div className="editing-actions">
      <button type="button" className="tool-button" disabled={lines.length >= PERT_MAX_LINES} onClick={() => {
        rowKeys.append();
        setLines([...lines, blankPertLine()]);
      }}>Add line</button>
    </div>
  </EditSection>;
}
