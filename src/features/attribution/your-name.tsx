"use client";
import { recordAction } from "@/features/diagnostics/capture";

import { useAuth } from "@/features/auth/auth-context";
import { useWorkspaceDraft } from "@/features/editing/editor-session";
import { useEffect, useMemo, useId, useRef, useState, useSyncExternalStore } from "react";
import { z } from "zod";
import type { BrowserProfile } from "@/contracts/local-attribution";
import { getBrowserActor, setBrowserProfile, subscribeBrowserActor } from "./browser-actor";

const serverActor = () => null;
type ProfileField = "displayName" | "email" | "initials";
const profileFields: readonly ProfileField[] = ["displayName", "email", "initials"];
function profileField(path: readonly PropertyKey[]): ProfileField | null {
  return profileFields.find(field => field === path[0]) ?? null;
}
export function useCurrentActor(): BrowserProfile | null {
  const { mode, user } = useAuth();
  const local = useSyncExternalStore(subscribeBrowserActor, getBrowserActor, serverActor);
  return useMemo(() => mode === "unprotected-local" ? local : user
    ? { actorKey: user.userId, displayName: user.name, email: "", initials: "" } : null, [mode, user, local]);
}
export function NameDialog({ initialProfile, required = false, onSaved, onClose }: {
  initialProfile: BrowserProfile | null; required?: boolean; onSaved: () => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const helpId = useId(), errorId = useId();
  const [name, setName] = useState(initialProfile?.displayName ?? "");
  const [email, setEmail] = useState(initialProfile?.email ?? "");
  const [initials, setInitials] = useState(initialProfile?.initials ?? "");
  useWorkspaceDraft({
    dirty: name !== (initialProfile?.displayName ?? "") || email !== (initialProfile?.email ?? "") || initials !== (initialProfile?.initials ?? ""),
    discard: onClose,
  });
  const [error, setError] = useState<{ message: string; field: ProfileField | null } | null>(null);
  const inputs = useRef<Partial<Record<ProfileField, HTMLInputElement | null>>>({});
  // Mark only the field the error belongs to; a form-level error (no field) marks none. role="alert" announces both.
  const fieldError = (field: ProfileField) => error?.field === field
    ? { "aria-invalid": true as const, "aria-describedby": field === "displayName" ? `${helpId} ${errorId}` : errorId }
    : { "aria-describedby": field === "displayName" ? helpId : undefined };
  // Focus after commit, so the field already carries aria-invalid and the error description.
  useEffect(() => { if (error?.field) inputs.current[error.field]?.focus(); }, [error]);
  // An edit clears the error only when it belongs to the edited field (or to the whole form).
  const edited = (field: ProfileField) => setError(current => current && current.field !== null && current.field !== field ? current : null);
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const element = dialog.current;
    element?.showModal(); recordAction("dialog.opened");
    return () => { element?.close(); if (opener?.isConnected) opener.focus(); };
  }, []);
  return <dialog ref={dialog} className="backup-dialog" aria-label="Your name" aria-describedby={helpId} onCancel={onClose}>
    <form noValidate onSubmit={event => {
      event.preventDefault();
      try { setBrowserProfile({ displayName: name, email: email.trim(), initials }); }
      catch (failure) {
        const issue = failure instanceof z.ZodError ? failure.issues[0] : undefined;
        setError({ message: issue?.message ?? "Could not save your local profile in this browser. Try a different browser.", field: issue ? profileField(issue.path) : null });
        return;
      }
      onSaved();
    }}>
      <div className="backup-dialog-body local-name-form">
        <h2>Your name</h2>
        <p id={helpId}>{required ? "Enter your name before editing. " : ""}Your name is saved alongside your edits. This profile is stored in this browser only, and changing it later does not alter earlier history. Email and initials are optional and also stay in this browser.</p>
        <label>Your name<input ref={element => { inputs.current.displayName = element; }} autoFocus required maxLength={80} value={name} {...fieldError("displayName")} onChange={event => { setName(event.target.value); edited("displayName"); }} /></label>
        <label>Email (optional)<input ref={element => { inputs.current.email = element; }} type="email" maxLength={254} value={email} {...fieldError("email")} onChange={event => { setEmail(event.target.value); edited("email"); }} /></label>
        <label>Initials (optional)<input ref={element => { inputs.current.initials = element; }} maxLength={8} value={initials} {...fieldError("initials")} onChange={event => { setInitials(event.target.value); edited("initials"); }} /></label>
        {error ? <p id={errorId} className="backup-error" role="alert">{error.message}</p> : null}

      </div>
      <footer role="none" className="dialog-workflow-footer"><button type="button" className="tool-button" onClick={onClose}>Cancel</button><button className="tool-button primary-action" type="submit">Save name</button></footer>
    </form>
  </dialog>;
}
/** Avatar initials: the optional profile initials exactly as entered, otherwise the first letters of up to two name words. */
export function actorInitials(profile: Pick<BrowserProfile, "displayName" | "initials">): string {
  const chosen = profile.initials?.trim();
  if (chosen) return chosen;
  const words = profile.displayName.trim().split(/\s+/).filter(Boolean);
  return words.slice(0, 2).map(word => Array.from(word)[0] ?? "").join("").toUpperCase() || "?";
}

/** The local-name line shown in the avatar menu (D-097): who edits, or that a name is needed. */
export function actorStatusText(profile: BrowserProfile | null, editing: boolean): string {
  return profile ? `${editing ? "Editing as" : "Local name:"} ${profile.displayName}` : "Name required to edit";
}
/** Inline local-name line with the Your name button, used by the admin page banner. */
export function YourName({ editing, onOpen }: { editing: boolean; onOpen: () => void }) {
  const actor = useCurrentActor();
  const { mode } = useAuth();
  if (mode === "entra") return actor ? <span className="actor-name">{actor.displayName}</span> : null;
  return <div className="actor-status">
    <span className="actor-name">{actorStatusText(actor, editing)}</span>
    <button type="button" className="your-name-trigger" onClick={onOpen}>Your name</button>
  </div>;
}
