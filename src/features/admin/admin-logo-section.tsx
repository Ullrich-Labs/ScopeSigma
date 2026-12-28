"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { companyLogoErrors, companyLogoMaxBytes, companyLogoMaxMb, type CompanyLogoMetadata } from "@/contracts/company-logo";
import { browserActorHeaders } from "@/features/attribution/browser-actor";
import { FilePicker } from "@/features/editing/file-picker";
import { LocalTimestamp } from "@/shared/local-timestamp";
import { AdminErrorDetails, AdminRequestError, type AdminFailureDetails } from "./admin-error";

type Preview = CompanyLogoMetadata & { preview: string };
type LogoResponse = { logo: Preview | null; replaced?: boolean };

async function logoRequest(token: string, method: "GET" | "PUT" | "DELETE", body?: File, signal?: AbortSignal): Promise<LogoResponse> {
  const response = await fetch("/api/admin/company-logo", {
    method, body, signal, cache: "no-store", headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(method === "GET" ? {} : browserActorHeaders()),
    },
  });
  const result = await response.json();
  if (!response.ok) throw new AdminRequestError(result.error?.message ?? "The admin request failed.", result.error?.code ?? "", result.error?.details);
  return result;
}

function LogoPreview({ src, width, height }: { src: string; width?: number; height?: number }) {
  return <div className="admin-logo-preview">
    {/* eslint-disable-next-line @next/next/no-img-element -- local blob or verified raster data from the Admin API */}
    <img src={src} alt="Company logo" width={width} height={height} />
  </div>;
}

export function AdminLogoSection({ token = "", localActorReady = true, onName, onExpired }: {
  token?: string;
  localActorReady?: boolean;
  onName?: () => void;
  onExpired?: (error: unknown) => void;
}) {
  const queryKey = ["admin-company-logo", useId()];
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => logoRequest(token, "GET", undefined, signal),
    retry: false, gcTime: 0, refetchOnWindowFocus: false,
  });
  const [draft, setDraft] = useState<{ file: File; preview: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<"upload" | "remove" | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [details, setDetails] = useState<AdminFailureDetails>(null);
  const [selection, setSelection] = useState(0);
  const picker = useRef<HTMLDivElement>(null);
  const removeButton = useRef<HTMLButtonElement>(null);
  const errorId = useId();
  const logo = query.data?.logo;
  const previewUrl = draft?.preview;
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);
  const loadError = query.error;
  useEffect(() => {
    if (loadError instanceof AdminRequestError && loadError.code === "ADMIN_SESSION_EXPIRED") onExpired?.(loadError);
  }, [loadError, onExpired]);

  function clearMessage() { setMessage(""); setError(""); setDetails(null); }
  function resetPicker() {
    setSelection(current => current + 1);
    requestAnimationFrame(() => picker.current?.querySelector("button")?.focus());
  }

  function showRemovalConfirmation(open: boolean) {
    setConfirming(open);
    requestAnimationFrame(() => removeButton.current?.focus());
  }

  async function save(action: "upload" | "remove") {
    if (busy || (action === "upload" && !draft)) return;
    clearMessage();
    if (!localActorReady) { setError(companyLogoErrors.ACTOR_REQUIRED); return; }
    setBusy(action);
    try {
      const result = await logoRequest(token, action === "upload" ? "PUT" : "DELETE", action === "upload" ? draft?.file : undefined);
      queryClient.setQueryData(queryKey, result);
      setDraft(null);
      setConfirming(false);
      resetPicker();
      setMessage(action === "remove" ? "Logo removed. Customer reports show no logo."
        : result.replaced ? "Logo replaced." : "Logo uploaded. Customer reports now show it.");
    } catch (failure) {
      if (failure instanceof AdminRequestError && failure.code === "ADMIN_SESSION_EXPIRED") { onExpired?.(failure); return; }
      if (failure instanceof AdminRequestError && Object.hasOwn(companyLogoErrors, failure.code)) {
        if (failure.code !== "ACTOR_REQUIRED") setDraft(null);
        setError(companyLogoErrors[failure.code as keyof typeof companyLogoErrors]);
        return;
      }
      setError("Could not save the logo. Try again.");
      setDetails(failure instanceof AdminRequestError
        ? { code: failure.code, message: failure.originalMessage, details: failure.details }
        : { code: "LOGO_REQUEST_FAILED", message: "The server did not complete the logo request." });
    } finally { setBusy(null); }
  }

  return <section className="admin-panel">
    <h2>Company logo</h2>
    <p>Shown in the header of customer reports (screen, print and PDF). One logo for this installation.</p>
    {query.isPending ? <p role="status">Loading logo…</p> : query.isError ? <p className="editing-error" role="alert">
      Could not load the logo. <button className="tool-button" onClick={() => void query.refetch()}>Retry</button>
    </p> : <>
      {logo ? <>
        <LogoPreview src={logo.preview} width={logo.width} height={logo.height} />
        <p>Uploaded <LocalTimestamp iso={logo.uploadedAt} /> by {logo.uploadedBy} · {logo.width} × {logo.height} px · {(logo.size / 1024).toLocaleString(undefined, { maximumFractionDigits: 1, minimumFractionDigits: 1 })} KB</p>
      </> : <p>No logo uploaded. Customer reports show no logo.</p>}
      {!localActorReady && <p>Enter Your name before changing the logo. <button className="tool-button" onClick={onName}>Your name</button></p>}
      <div ref={picker}>
        <FilePicker key={selection} label="Logo file" help={`PNG or JPEG, up to ${companyLogoMaxMb} MB. Wide logos work best (about 4:1).`}
          accept=".png,.jpg,.jpeg,image/png,image/jpeg" disabled={!!busy} invalid={!!error}
          errorId={error ? errorId : undefined} onChange={event => {
            const file = event.currentTarget.files?.[0];
            if (!file) return;
            clearMessage();
            setConfirming(false);
            if (file.size > companyLogoMaxBytes) {
              setDraft(null);
              setError(companyLogoErrors.LOGO_TOO_LARGE);
              return;
            }
            setDraft({ file, preview: URL.createObjectURL(file) });
          }} />
      </div>
      {draft && <>
        <LogoPreview src={draft.preview} />
        <p>Not saved yet</p>
        <button className="tool-button primary-action" disabled={!!busy} onClick={() => void save("upload")}>
          {busy === "upload" ? "Uploading…" : logo ? "Replace logo" : "Upload logo"}
        </button>{" "}
        <button className="tool-button" disabled={!!busy} onClick={() => { setDraft(null); clearMessage(); resetPicker(); }}>Cancel</button>
      </>}
      {logo && (confirming ? <div className="access-confirm">
        <span>Remove the company logo? Customer reports will show no logo.</span>
        <button ref={removeButton} className="tool-button danger-action" disabled={!!busy} onClick={() => void save("remove")}>
          {busy === "remove" ? "Removing…" : "Remove logo"}
        </button>{" "}
        <button className="tool-button" disabled={!!busy} onClick={() => showRemovalConfirmation(false)}>Cancel</button>
      </div> : <>{" "}<button ref={removeButton} className="tool-button danger-action" disabled={!!busy} onClick={() => {
        setDraft(null);
        clearMessage();
        showRemovalConfirmation(true);
      }}>Remove logo…</button></>)}
      {error && <p id={errorId} className="editing-error" role="alert">{error}</p>}
      <AdminErrorDetails failure={details} />
      {message && <p className="editing-success" role="status">{message}</p>}
      <span className="sr-only" role="status">{busy ? "Working…" : ""}</span>
    </>}
  </section>;
}
