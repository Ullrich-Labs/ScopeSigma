"use client";

import { CircleHelp } from "lucide-react";
import { setFieldHelp, useFieldHelp } from "./help-preference";

/** Field help on/off (D-099). D-137 moved it from the header into the Help menu; the stored key is unchanged. */
export function FieldHelpControl({ className = "tool-button" }: { className?: string }) {
  const enabled = useFieldHelp();
  return <button type="button" className={`${className} field-help-control`} aria-pressed={enabled} onClick={() => setFieldHelp(!enabled)}>
    <span className="app-menu__icon" aria-hidden="true"><CircleHelp size={15} /></span>Field help{" "}<span className="field-help-control__state" aria-hidden="true">{enabled ? "On" : "Off"}</span>
  </button>;
}
