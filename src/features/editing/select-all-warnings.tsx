"use client";

export function SelectAllWarnings({ warnings, excludedRules = [], acknowledged, disabled, onChange }: {
  warnings: { id: string; rule?: string }[];
  excludedRules?: string[];
  acknowledged: string[];
  disabled: boolean;
  onChange: (ids: string[]) => void;
}) {
  // One warnings dialog is open at a time, so a fixed id is unique on the page.
  const noteId = "warnings-select-all-note";
  const eligible = warnings.filter(w => !excludedRules.includes(w.rule ?? w.id.split(":")[0]!)).map(w => w.id);
  if (!eligible.length) return null;
  const count = eligible.filter(id => acknowledged.includes(id)).length;
  const hasExcluded = eligible.length < warnings.length;
  return <><label className="warnings-select-all"><input type="checkbox" disabled={disabled} aria-describedby={hasExcluded ? noteId : undefined}
    checked={count === eligible.length}
    ref={input => { if (input) input.indeterminate = count > 0 && count < eligible.length; }}
    onChange={event => onChange(event.target.checked ? [...new Set([...acknowledged, ...eligible])] : acknowledged.filter(id => !eligible.includes(id)))} />
    <span>{hasExcluded ? "Select all other warnings" : "Select all warnings"}</span>
  </label>{hasExcluded ? <p id={noteId} className="detail-note">Retirement warnings and warnings about older export files need their own tick.</p> : null}</>;
}
