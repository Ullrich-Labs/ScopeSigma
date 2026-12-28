"use client";

import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type InputHTMLAttributes } from "react";
import { percentageFromRate, rateFromPercentage } from "@/shared/percentage";
import { phaseDurationHours, phaseDurationMinutes, phaseDurationRoundTrips } from "./phase-duration";
import { useEditorReport } from "@/features/editing/editor-session";

export const NumericValidationContext = createContext<(id: string, invalid: boolean) => void>(() => {});
export function useNumericValidation() {
  const [errors, setErrors] = useState<Record<string, boolean>>({});
  const report = useCallback((id: string, invalid: boolean) => setErrors(current => {
    if (!!current[id] === invalid) return current;
    if (invalid) return { ...current, [id]: true };
    const next = { ...current }; delete next[id]; return next;
  }), []);
  return { report, invalid: Object.keys(errors).length > 0 };
}

function rejectedEntryMessage(message: string) {
  return `Value not accepted. ${message}`;
}

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "onChange" | "maxLength" | "min" | "max"> & {
  value: string | number;
  onValueChange: (text: string) => void;
  integer?: boolean;
  percentage?: boolean;
  durationInHours?: boolean;
  maxIntegerDigits?: number;
  maxDecimals?: number;
  positive?: boolean;
  /** Largest accepted value (inclusive), checked as the user types, e.g. 100 for completion. */
  maxValue?: number;
  /** Extra rule for a complete entry, returning a message or null, e.g. the server's exact format. */
  validate?: (text: string) => string | null;
  preservedValue?: string;
};

/** Keep the entered text separate from its exact storage representation. */
export function NumericInput({ value, onValueChange, integer = false, percentage = false, durationInHours = false, maxIntegerDigits = 12,
  maxDecimals = 6, positive = false, maxValue, validate, preservedValue, disabled, required, ...props }: Props) {
  const format = (input: string | number) => percentage ? percentageFromRate(String(input))
    : durationInHours ? phaseDurationHours(String(input)) : String(input);
  const [draft, setDraft] = useState({ external: value, text: format(value), rejected: "", touched: false });
  if (draft.external !== value) setDraft({ external: value, text: format(value), rejected: "", touched: false });
  const input = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const report = useContext(NumericValidationContext);
  const decimalLimit = integer ? 0 : maxDecimals;
  const formatMessage = integer ? "Enter a whole number using digits 0–9 only."
    : `Use digits 0–9 and a dot (.) for decimals, with up to ${decimalLimit} decimal places.`;
  const limitMessage = `Use up to ${maxIntegerDigits} digits before the dot${integer ? "." : ` and ${decimalLimit} decimal places.`}`;
  const maximumError = (text: string) => maxValue !== undefined && Number(text) > maxValue
    ? `Use a number from 0 to ${maxValue}.` : "";
  const preservedText = preservedValue === undefined ? undefined : format(preservedValue);
  const preserved = draft.text === preservedText && /^\d+(?:\.\d+)?$/.test(draft.text);
  const complete = integer ? /^\d+$/.test(draft.text) : /^\d+(?:\.\d+)?$/.test(draft.text);
  const [whole = "", fraction = ""] = draft.text.split(".");
  const outOfRange = whole.length > maxIntegerDigits || fraction.length > decimalLimit;
  const unsafeInteger = integer && complete && !Number.isSafeInteger(Number(draft.text));
  const error = disabled ? "" : draft.rejected || (draft.text === "" ? required && draft.touched ? "Enter a number." : ""
    : !complete ? formatMessage
    : !preserved && outOfRange ? limitMessage
    : unsafeInteger ? "That whole number is too large (maximum is 9,007,199,254,740,991)."
    : maximumError(draft.text) || (!preserved && validate ? validate(draft.text) ?? ""
      : positive && !/[1-9]/.test(draft.text) ? "Enter a percentage greater than 0." : ""));
  // A whole-number draft keeps its last valid number while the text is cleared or
  // incomplete; that entered text is still unsaved work for the editor session.
  const unsavedInput = typeof value === "number" ? !(complete && Number(draft.text) === value)
    : durationInHours && draft.text !== "" && !complete;
  useEditorReport({ unsavedInput });
  useEffect(() => { report(errorId, !!error); }, [error, errorId, report]);
  useEffect(() => () => report(errorId, false), [errorId, report]);
  useEffect(() => { input.current?.setCustomValidity(error); }, [error]);
  const reject = (message: string) => {
    input.current?.setCustomValidity(message);
    setDraft(current => ({ ...current, rejected: message, touched: true }));
  };
  return <div className="numeric-field-control">
    <div className={percentage ? "numeric-input-with-unit" : undefined}>
      <input {...props} ref={input} type="text" inputMode={integer ? "numeric" : "decimal"} disabled={disabled} required={required}
        value={draft.text} aria-invalid={!!error || props["aria-invalid"] || undefined}
        aria-describedby={[props["aria-describedby"], error ? errorId : undefined].filter(Boolean).join(" ") || undefined}
        onInput={event => {
          // Replacing a refused edit with the unchanged valid value may not fire
          // React onChange; the native input event still acknowledges correction.
          if (draft.rejected && event.currentTarget.value === draft.text) {
            event.currentTarget.setCustomValidity("");
            setDraft(current => ({ ...current, rejected: "", touched: true }));
          }
          props.onInput?.(event);
        }}
        onChange={event => {
          const text = event.target.value;
          const lexical = integer ? /^\d*$/ : /^\d*(?:\.\d*)?$/;
          const [integerText = "", fractionalText = ""] = text.split(".");
          const unchangedSaved = text === preservedText;
          const rejected = !lexical.test(text) ? rejectedEntryMessage(formatMessage) : maximumError(text) ||
            (!unchangedSaved && (integerText.length > maxIntegerDigits || fractionalText.length > decimalLimit) ? rejectedEntryMessage(limitMessage) : "");
          if (rejected) {
            event.target.value = draft.text; reject(rejected); return;
          }
          let stored = percentage ? rateFromPercentage(text) : text;
          if (durationInHours) {
            if (text !== "" && !/^\d+(?:\.\d+)?$/.test(text)) stored = String(value);
            else if (unchangedSaved) stored = preservedValue!;
            else {
              stored = phaseDurationMinutes(text);
              if (!phaseDurationRoundTrips(text, stored)) {
                event.target.value = draft.text;
                reject(rejectedEntryMessage("Use fewer decimal places so the duration can be saved exactly."));
                return;
              }
            }
            if ((stored.split(".")[0]?.length ?? 0) > 12) {
              event.target.value = draft.text;
              reject(rejectedEntryMessage("Enter a shorter working duration."));
              return;
            }
          }
          // Empty integer drafts remain empty in the control, never silently becoming zero.
          const numberValid = text !== "" && /^\d+$/.test(text) && Number.isSafeInteger(Number(text));
          const external = typeof value === "number" ? numberValid ? Number(text) : value : stored;
          event.target.setCustomValidity("");
          setDraft({ external, text, rejected: "", touched: true });
          if (typeof value !== "number" || numberValid) onValueChange(stored);
        }}
        onPaste={event => {
          // Reject the whole pasted edit; never silently strip spaces, commas or letters.
          const text = event.clipboardData.getData("text");
          if (!(integer ? /^\d*$/ : /^[\d.]*$/).test(text)) { event.preventDefault(); reject(rejectedEntryMessage(formatMessage)); }
        }} />
      {percentage ? <span className="numeric-input-unit" aria-hidden="true">%</span> : null}
    </div>
    {error ? <small id={errorId} className="numeric-input-error" role="alert">{error}</small> : null}
    {preserved && outOfRange ? <small className="detail-note">The saved value is kept as-is. Leave it unchanged or enter a value within the current limit.</small> : null}
  </div>;
}
