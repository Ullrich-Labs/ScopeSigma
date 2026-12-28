"use client";
import { recordAction } from "@/features/diagnostics/capture";
import { ExternalLink } from "lucide-react";
import { plainLabel } from "@/shared/plain-language";

import { AdminLink } from "@/features/admin/admin-screen";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import type { AboutDetails } from "@/contracts/about";
import { readWorkspace } from "@/features/scope/api";
import { aboutFields, aboutPlainText } from "@/shared/about-format";
import { PRODUCT_NAME, SOURCE_REPOSITORY_URL } from "@/shared/product-name";

export function AboutDialog({ details, error, onRetry, onClose }: {
  details: AboutDetails | undefined; error: boolean; onRetry: () => void; onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [copyStatus, setCopyStatus] = useState("");
  useEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog?.showModal(); recordAction("dialog.opened");
    return () => { dialog?.close(); if (opener?.isConnected) opener.focus({ preventScroll: true }); };
  }, []);
  return <dialog ref={ref} className="backup-dialog about-dialog" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <header role="none"><h2 id={titleId}>{`About ${PRODUCT_NAME}`}</h2></header>
    <div className="backup-dialog-body">
      {error ? <p role="alert">{details ? "Could not refresh build details. Showing the last loaded details." : "Build details could not be loaded."} <button type="button" className="tool-button" onClick={onRetry}>Retry</button></p> : null}
      {details ? <p>{details.releaseLabel}</p> : !error ? <p role="status">Loading build details…</p> : null}
      <p className="muted about-licence">© 2026 René Ullrich. Open-source software under the GNU Affero General Public License, version 3 or later (AGPL-3.0-or-later), provided without warranty. Licence terms, including commercial licensing by arrangement, are in the LICENSE and LICENSING.md files.</p>
      <p className="muted about-links"><a href={SOURCE_REPOSITORY_URL} target="_blank" rel="noopener noreferrer">Source code (new tab)<ExternalLink size={14} aria-hidden="true" /></a>{" · "}<a href="/third-party-notices" target="_blank" rel="noopener noreferrer">Third-party notices (new tab)<ExternalLink size={14} aria-hidden="true" /></a></p>
      {details ? <details><summary>Technical details</summary><dl className="about-details">{aboutFields(details).map(field => <div key={field.label}><dt>{field.label}</dt><dd>{field.value}</dd></div>)}</dl>
        <p className="muted">This date shows when the database update was created, not when it was installed. The update name is not shown here.</p></details>
      : null}
      <p role="status">{copyStatus}</p>
    </div>
    <footer role="none"><AdminLink /><a className="tool-button" href="/diagnostics" target="_blank" rel="noopener">Open diagnosis<span className="sr-only"> (new tab)</span><ExternalLink size={14} aria-hidden="true" /></a><button type="button" className="tool-button" disabled={!details} onClick={async () => {
      try { await navigator.clipboard.writeText(aboutPlainText(details!)); setCopyStatus("Details copied."); }
      catch { ref.current?.querySelector("details")?.setAttribute("open", ""); setCopyStatus("Could not copy automatically. Select and copy the details above."); }
    }}>Copy details</button><button type="button" className="tool-button primary-action" onClick={onClose}>Close</button></footer>
  </dialog>;
}

export function useAbout() {
  return useQuery({ queryKey: ["about"], queryFn: ({ signal }) => readWorkspace<AboutDetails>("/api/about", signal),
    refetchOnReconnect: false, refetchOnWindowFocus: false });
}

/** The release and short revision at the end of the status bar (D-091, moved there by D-137). */
export function BuildVersion() {
  const about = useAbout();
  // Render nothing until the server supplies recorded build details.
  return about.data ? <span className="status-bar__version" data-testid="build-version">{about.data.releaseLabel} · rev {plainLabel(about.data.sourceRevisionShort)}</span> : null;
}

/** The About dialog opened from the Help menu (D-091; D-137 moved its launcher into the menu). */
export function AboutScopeSigma({ onClose }: { onClose: () => void }) {
  const about = useAbout();
  // Read the build details again on every open, as the former header button did.
  const { refetch } = about;
  useEffect(() => { void refetch(); }, [refetch]);
  return <AboutDialog details={about.data} error={about.isError} onRetry={() => void about.refetch()} onClose={onClose} />;
}
