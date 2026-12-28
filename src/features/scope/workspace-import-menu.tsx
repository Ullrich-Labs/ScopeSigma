"use client";
import { ChevronDown, FileUp } from "lucide-react";
import { useId } from "react";
import { AppMenu, MenuItem } from "@/features/shell/app-menu";
import { ControlTip } from "@/features/shell/control-tip";

const importAction = "Read logged effort from Jira…";

export function WorkspaceImportMenu({ status, onImport }: {
  status: "ready" | "loading" | "error";
  onImport: () => void;
}) {
  const reasonId = useId();
  const unavailableReason = status === "ready" ? null
    : status === "error" ? "Editing data could not be loaded." : "Loading editing data…";
  return <AppMenu label="Import" className="import-menu" triggerClassName="tool-button has-tip"
    triggerContent={<><FileUp size={14} aria-hidden="true" />
      <span className="sr-only">Import</span>
      <span className="import-menu__label"><span aria-hidden="true">Import</span><ChevronDown size={13} aria-hidden="true" /></span>
      <ControlTip text="Import" align="end" />
    </>}>
    <MenuItem aria-label={importAction} aria-disabled={unavailableReason ? true : undefined}
      aria-describedby={unavailableReason ? reasonId : undefined} keepOpen={Boolean(unavailableReason)}
      onSelect={() => { if (!unavailableReason) onImport(); }}>
      {unavailableReason ? <span>
        {importAction}
        <span id={reasonId} className="app-menu__hint block">{unavailableReason}</span>
      </span> : importAction}
    </MenuItem>
  </AppMenu>;
}
