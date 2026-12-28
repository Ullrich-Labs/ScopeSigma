"use client";
import type { ReactNode } from "react";
import { DEPARTMENT_LABEL } from "@/domain/department";
import { Field } from "@/features/editing/editor-modal";
import type { LifecycleState } from "@/shared/enumerations";
import { vocabularyChoiceLabel } from "@/shared/plain-language";

export type DepartmentChoice = { id: string; name: string; lifecycleState?: LifecycleState };

/**
 * D-208: the required Department/Expertise choice of a work package. The caller passes the choices
 * (active entries, a retired entry only while the item still uses it, and entries created inline in
 * this editor). "New department…" is the shared inline-choice control (#931), passed as `actions`.
 */
export function DepartmentField({ choices, value, onChange, actions }: {
  choices: DepartmentChoice[]; value: string | null; onChange: (id: string | null) => void; actions?: ReactNode;
}) {
  return <>
    <Field required path={["departmentId"]} helpKey="discipline" label={DEPARTMENT_LABEL}>
      {/* No native `required`: the server error marks and focuses the field like the other editor fields. */}
      <select aria-required="true" value={value ?? ""} onChange={event => onChange(event.target.value || null)}>
        <option value="">Choose {DEPARTMENT_LABEL}</option>
        {choices.map(row => <option key={row.id} value={row.id}>{vocabularyChoiceLabel(row.name, row.lifecycleState)}</option>)}
      </select>
    </Field>
    {actions ? <div className="editing-choices">{actions}</div> : null}
  </>;
}
