"use client";
import { RotateCcw } from "lucide-react";
import { SavedState } from "@/features/shell/saved-state";
import { fullDateTime, localTime, utcTime } from "@/features/diagnostics/diagnostics-format";
import { BuildVersion } from "@/features/about/about-scopesigma";

export type StatusMode = "Viewing" | "Editing" | "Editing paused";

/**
 * The one workspace status bar (D-137 / ADR-075). The start shows the current tab view's summary
 * (rows and scope, or the Baselines/Plan/Calculators equivalents) through the view slot. The end shows the
 * snapshot on Scope and Estimates ("Refreshing…" while it is read again; never a
 * freshness claim), the Hidden/Archived project state, the mode and the build version.
 */
export function StatusBar({ viewTarget, snapshot, hidden, archived, mode, databaseRestart }: {
  viewTarget: (element: HTMLDivElement | null) => void; snapshot: { sequence: number; refreshing: boolean } | null;
  hidden: boolean; archived: boolean; mode: StatusMode; databaseRestart: string | null;
}) {
  return <footer className="status-bar" aria-label="Status bar" data-region="status">
    <div className="status-bar__view" ref={viewTarget} />
    <div className="status-bar__items">
      {snapshot ? <span data-testid="status-snapshot"><SavedState sequence={snapshot.sequence} refreshing={snapshot.refreshing} /></span> : null}
      {hidden ? <span className="status-bar__tag">Hidden</span> : null}
      {archived ? <span className="status-bar__tag">Archived</span> : null}
      <span data-testid="status-mode">{mode}</span>
      {databaseRestart ? <span className="status-bar__tag status-bar__fact" data-testid="status-database-restart" title={`Database restarted ${utcTime(databaseRestart)}`}>
        <RotateCcw size={12} aria-hidden="true" /><span aria-hidden="true">Database restarted {localTime(databaseRestart, "clock")}</span>
        <span className="sr-only">Database restarted {fullDateTime(databaseRestart)}</span>
      </span> : null}
      <BuildVersion />
    </div>
  </footer>;
}
