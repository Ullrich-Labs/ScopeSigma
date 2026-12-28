"use client";

import { FolderOpen } from "lucide-react";
import { useId, useRef, useState, type ChangeEventHandler, type ComponentProps } from "react";
import { Field } from "./editor-modal";

export function FilePicker({ disabled, onChange, accept = ".json,application/json", focus, invalid = false, errorId, ...field }: Omit<ComponentProps<typeof Field>, "children"> & {
  disabled: boolean;
  accept?: string;
  focus?: boolean;
  invalid?: boolean;
  errorId?: string;
  onChange: ChangeEventHandler<HTMLInputElement>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const fileNameId = useId();
  const [fileName, setFileName] = useState("");
  return <Field {...field}>
    {/* Field wires its label and descriptions onto this direct native child. */}
    <input ref={input} className="sr-only file-picker-input" type="file" accept={accept} tabIndex={-1} disabled={disabled} aria-invalid={invalid || undefined} aria-describedby={errorId} onChange={event => {
      setFileName(event.target.files?.[0]?.name ?? "");
      onChange(event);
      // The handler has taken the File; clearing lets the same file be chosen again after editing it.
      event.currentTarget.value = "";
    }} />
    <div className="file-picker">
      <button type="button" className="tool-button" data-autofocus={focus ? "" : undefined} aria-describedby={[fileNameId, errorId].filter(Boolean).join(" ")} disabled={disabled} onClick={() => input.current?.click()}>Choose file</button>
      <button type="button" className="file-picker-field" aria-label={`Select file for ${field.label}: ${fileName || "Click here to select a file"}`} aria-describedby={[fileNameId, errorId].filter(Boolean).join(" ")} disabled={disabled} onClick={() => input.current?.click()}>
        <FolderOpen size={18} aria-hidden="true" />
        <span id={fileNameId} title={fileName || undefined}>{fileName || "Click here to select a file"}</span>
      </button>
    </div>
  </Field>;
}
