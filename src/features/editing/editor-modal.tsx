"use client";
import { isLeavingInvalidSession } from "@/features/auth/client-session";
import { recordAction } from "@/features/diagnostics/capture";
import { NumericInput } from "./numeric-input";
import { calculatorMessage, plainMessage } from "@/shared/plain-language";

import { FieldHelp } from "@/features/help/field-help-trigger";
import type { FieldHelpId } from "@/features/help/field-help";
import { X } from "lucide-react";
import { Children, cloneElement, createContext, isValidElement, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode, type RefObject } from "react";
import { EditingRequestError } from "@/features/editing/api";
import { currentValidationIssues, editorIssuePath, issuesForPaths, type ValidationPath } from "@/features/editing/validation-paths";
import { useEditorHost, useEditorReport, useWorkspaceDraft } from "@/features/editing/editor-session";
import { guardActionLabel, guardCopy, type GuardPhase } from "@/features/editing/editor-session-state";

type ValidationSource = { error: Error | null; submitted: object | undefined };
const ValidationContext = createContext<{ sources: ValidationSource[]; draft: object }>({ sources: [], draft: {} });

export function EditorValidation({ sources, draft, children }: { sources: ValidationSource[]; draft: object; children?: ReactNode }) {
  return <ValidationContext.Provider value={{ sources, draft }}>{children}</ValidationContext.Provider>;
}

function useFieldErrors(path?: ValidationPath, aliases: ValidationPath[] = []) {
  const { sources, draft } = useContext(ValidationContext);
  if (!path) return [];
  return sources.flatMap(({ error, submitted }) => error instanceof EditingRequestError && [400, 422].includes(error.status)
    ? issuesForPaths(currentValidationIssues(error.failure, submitted, draft), error.failure, [path, ...aliases]).map(issue => ({ ...issue, message: calculatorMessage(issue.message, typeof error.failure.details?.calculationCode === "string" ? error.failure.details.calculationCode : error.failure.code) })) : []);
}

/** How a pane-hosted editor reaches its close request (the pane's ×, "Back to grid" and Escape run through it). */
export type EditorCloseRequest = (after?: () => void) => void;
const PaneEditorContext = createContext<{ register: (request: EditorCloseRequest) => () => void; onBusyClose?: (leave: () => void) => void } | null>(null);

/**
 * Editors inside this provider render as a docked details-pane activity instead of a native modal
 * (D-137 / ADR-075 §3.10, §4.5). `register` receives the editor's close request, so the pane frame's ×,
 * "Back to grid" and Escape show the same inline discard confirmation as Cancel.
 */
export function PaneEditorProvider({ register, onBusyClose, children }: {
  register: (request: EditorCloseRequest) => () => void;
  /** A close request while a save runs: the host shows why it waits instead of ignoring it (ADR-075 §4.7). */
  onBusyClose?: (leave: () => void) => void;
  children: ReactNode;
}) {
  const value = useMemo(() => ({ register, onBusyClose }), [register, onBusyClose]);
  return <PaneEditorContext.Provider value={value}>{children}</PaneEditorContext.Provider>;
}

const meaningfulField = ':is(input:not([type="hidden"]),select,textarea):not(:disabled)';

/** The host consumes eligible Enter even when its action is unavailable, preventing native submission. */
export function editorKeyAction(event: {
  key: string; shiftKey?: boolean; ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean;
  defaultPrevented?: boolean; isComposing?: boolean; keyCode?: number;
}, context: {
  tag: string; type?: string; disabled?: boolean; readOnly?: boolean; inBody: boolean; nested: boolean;
  busy: boolean; asking: boolean; hostReadOnly: boolean; hasPrimary: boolean; hasPreview: boolean;
}): "save" | "preview" | "consume" | null {
  if (event.key !== "Enter" || event.defaultPrevented || event.isComposing || event.keyCode === 229
    || event.ctrlKey || event.altKey || event.metaKey || context.busy || context.asking || context.hostReadOnly
    || context.tag !== "INPUT" || !["text", "search", "number", "email", "url", "tel", "password"].includes(context.type || "text")
    || context.disabled || context.readOnly || !context.inBody || context.nested || (!context.hasPrimary && !context.hasPreview)) return null;
  return event.shiftKey ? context.hasPreview ? "preview" : "consume" : context.hasPrimary ? "save" : "consume";
}

/**
 * The editor host. Retained task dialogs (and editors outside a `PaneEditorProvider`) are native modals;
 * inside the provider the same editor renders as a pane activity with a non-scrolling header and D-135
 * footer (Cancel → Save, 9px gaps) and a scrolling body. Both variants share the inline discard
 * confirmation, the unknown-outcome options and the read-only draft after a profile change (ADR-075 §4.5,
 * §4.8, §4.9).
 */
export function EditorModal({ title, eyebrow = "Single-item editing", children, dirty = false, busy = false, busyLabel = "Saving…", onClose, size, footerNote, secondaryActions, primaryAction, footerAnnouncement, cancelLabel = "Cancel", navigationForm }: {
  size?: "standard"; footerNote?: ReactNode; secondaryActions?: ReactNode; primaryAction?: ReactNode; footerAnnouncement?: string;
  /** "Close" for an inspection activity without a draft (ADR-075 §3.10), otherwise "Cancel". */
  cancelLabel?: "Cancel" | "Close";
  navigationForm?: "text";
  title: string; eyebrow?: string; children: ReactNode; dirty?: boolean; busy?: boolean; busyLabel?: string; onClose: () => void;
}) {
  const pane = useContext(PaneEditorContext);
  const ref = useRef<HTMLElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  const previewOrigin = useRef<HTMLInputElement | null>(null);
  const wasBusy = useRef(false);
  const keyboardPreviewClick = useRef(false);
  const discardOpener = useRef<HTMLElement | null>(null);
  // What "Discard changes" continues with: Cancel closes the editor; the pane's × or "Back to grid" also
  // leave the pane (ADR-075 §4.5).
  const closeAfter = useRef<(() => void) | null>(null);
  const titleId = useId();
  const [discarding, setDiscarding] = useState(false);
  const [check, setCheck] = useState<{ phase: GuardPhase; error?: string }>({ phase: "ask" });
  const [copied, setCopied] = useState<{ message: string; text?: string } | null>(null);
  // Task dialogs and session editors both report their work to the workspace guard.
  const host = useEditorHost();
  const session = host.state;
  useEditorReport({ dirty, busy, busyReason: busyLabel });
  const workspaceOwned = useWorkspaceDraft({ dirty, busy, busyReason: busyLabel, discard: onClose }, !host.api);
  // Half-typed numeric text the draft does not hold yet counts as unsaved (ADR-075 4.3).
  const unsaved = dirty || !!session?.unsavedInput;
  // After a profile change the draft stays visible read-only; nothing is saved under another actor (§4.9).
  const readOnly = !!session?.readOnly;
  const unresolved = !!session && (session.uncertain || (readOnly && session.pending));
  const checkPhase: GuardPhase = check.phase === "ask" && session?.uncertainChecked ? "checked" : check.phase;
  const reloading = checkPhase === "reloading";
  const registerRoot = host.api?.registerRoot;
  useEffect(() => registerRoot?.(ref.current), [registerRoot]);
  useEffect(() => { if (readOnly) alertRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus(); }, [readOnly]);
  const requestClose: EditorCloseRequest = after => {
    if (readOnly) { alertRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus(); return; }
    const leave = after ?? onClose;
    if (busy) { pane?.onBusyClose?.(leave); return; }
    // An unknown save outcome is never a plain discard (§4.8); a clean form closes at once.
    if (!unsaved && !session?.uncertain) { leave(); return; }
    if (!discarding) discardOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeAfter.current = after ?? null;
    setDiscarding(true);
  };
  const discard = () => (closeAfter.current ?? onClose)();
  // The pane frame's ×, "Back to grid" and Escape use this editor's close request.
  const register = pane?.register;
  useEffect(() => register?.(requestClose));
  const keepEditing = () => {
    setDiscarding(false);
    closeAfter.current = null;
    const previous = discardOpener.current;
    requestAnimationFrame(() => {
      if (previous?.isConnected && ref.current?.contains(previous) && !previous.matches(":disabled")) previous.focus();
      else (ref.current?.querySelector<HTMLElement>(`.editing-dialog-body ${meaningfulField}`) ?? ref.current?.querySelector<HTMLButtonElement>("button:not(:disabled)"))?.focus();
    });
  };
  const reload = async () => {
    if (!session) return;
    setCheck({ phase: "reloading" });
    const result = await session.reload();
    setCheck(result.status === "ok" ? { phase: "checked" } : result.status === "failed" ? { phase: "reload-failed", error: result.message } : { phase: "ask" });
  };
  const retry = () => { if (!session) return; setCheck({ phase: "ask" }); keepEditing(); session.retry(); };
  const copyValues = async () => {
    const body = ref.current?.querySelector(".editing-dialog-body");
    const lines = Array.from(body?.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("input, select, textarea") ?? []).flatMap(control => {
      if (control instanceof HTMLInputElement && ["hidden", "button", "submit"].includes(control.type)) return [];
      if (control instanceof HTMLInputElement && ["checkbox", "radio"].includes(control.type) && !control.checked) return [];
      const label = control.getAttribute("aria-label") ?? control.labels?.[0]?.textContent?.trim() ?? control.name;
      const value = control instanceof HTMLInputElement && ["checkbox", "radio"].includes(control.type) ? "selected"
        : control instanceof HTMLSelectElement ? Array.from(control.selectedOptions).map(option => option.text).join(", ") : control.value;
      return [`${label}: ${value}`];
    });
    const text = [title, ...lines].join("\n");
    try { await navigator.clipboard.writeText(text); setCopied({ message: "Entered values copied." }); }
    catch { setCopied({ message: "Could not copy automatically. Select and copy the text below.", text }); }
  };
  const inPane = !!pane;
  useEffect(() => {
    const root = ref.current;
    if (inPane) {
      // Entering a pane editor focuses its first meaningful field (ADR-075 §5.1). Focus returns on Cancel or
      // after a save are owned by the workspace, which knows the launcher and the saved item.
      const frame = requestAnimationFrame(() => {
        // Preserve a field reached before this frame, but not the pane's automatic footer-focus rescue.
        if (!root?.isConnected || (root.contains(document.activeElement) && document.activeElement?.matches(meaningfulField))) return;
        (root.querySelector<HTMLElement>("[data-autofocus]:not(:disabled)") ?? root.querySelector<HTMLElement>(`.editing-dialog-body ${meaningfulField}`)
          ?? root.querySelector<HTMLElement>("h2"))?.focus({ preventScroll: true });
      });
      return () => cancelAnimationFrame(frame);
    }
    const dialog = root instanceof HTMLDialogElement ? root : null;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (dialog && !dialog.open) {
      dialog.showModal();
      dialog.querySelector<HTMLElement>("[data-autofocus]:not(:disabled)")?.focus({ preventScroll: true });
      recordAction("dialog.opened");
    }
    return () => {
      dialog?.close();
      if (opener?.isConnected && opener.getClientRects().length) opener.focus({ preventScroll: true });
      else document.querySelector<HTMLButtonElement>(".mode-trigger")?.focus({ preventScroll: true });
    };
  }, [inPane]);
  const sessionOwned = !!host.api || workspaceOwned;
  useEffect(() => {
    if (!dirty || sessionOwned) return;
    const protect = (event: BeforeUnloadEvent) => {
      if (!isLeavingInvalidSession()) event.preventDefault();
    };
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
  }, [dirty, sessionOwned]);
  const asking = discarding && !readOnly;
  useLayoutEffect(() => {
    if (wasBusy.current && !busy && previewOrigin.current) {
      const origin = previewOrigin.current;
      previewOrigin.current = null;
      requestAnimationFrame(() => { if (origin.isConnected && !origin.matches(":disabled") && !origin.readOnly) origin.focus({ preventScroll: true }); });
    }
    wasBusy.current = busy;
  }, [busy]);
  const editorKey = (event: KeyboardEvent<HTMLElement>) => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !ref.current?.contains(target)) return;
    const primary = ref.current.querySelector<HTMLButtonElement>("[data-editor-primary]");
    const preview = ref.current.querySelector<HTMLButtonElement>("[data-editor-preview]");
    const action = editorKeyAction({ ...event, isComposing: event.nativeEvent.isComposing }, {
      tag: target.tagName, type: target instanceof HTMLInputElement ? target.type : undefined,
      disabled: target.matches(":disabled"), readOnly: target instanceof HTMLInputElement && target.readOnly,
      inBody: !!target.closest(".editing-dialog-body"),
      nested: target.closest("dialog, [popover], .field-help") !== (ref.current instanceof HTMLDialogElement ? ref.current : null),
      busy, asking, hostReadOnly: readOnly, hasPrimary: !!primary, hasPreview: !!preview,
    });
    if (!action) return;
    event.preventDefault();
    const button = action === "preview" ? preview : action === "save" ? primary : null;
    if (!button || button.disabled) return;
    if (action === "preview") {
      previewOrigin.current = target as HTMLInputElement;
    }
    keyboardPreviewClick.current = action === "preview";
    try { button.click(); } finally { keyboardPreviewClick.current = false; }
    // A preview the click did not start (for example a failed reportValidity) must not pull focus back later.
    if (action === "preview") requestAnimationFrame(() => { if (!wasBusy.current && previewOrigin.current === target) previewOrigin.current = null; });
  };
  const clearClickPreviewOrigin = (event: { target: EventTarget }) => {
    if (!keyboardPreviewClick.current && event.target instanceof Element && event.target.closest("[data-editor-preview]")) previewOrigin.current = null;
  };
  const unknownCopy = guardCopy(readOnly ? "actor-changed" : "uncertain", checkPhase);
  const leaveLabel = checkPhase === "checked" ? "Discard changes" : guardActionLabel("leave");
  const reloadButton = <button type="button" className={readOnly ? "tool-button primary-action" : "tool-button"} disabled={reloading} onClick={() => void reload()}>{guardActionLabel("reload", checkPhase, reloading)}</button>;
  const checkError = check.error ? <p role="alert">{check.error}</p> : null;
  const body = <div className={`editing-dialog-body${inPane ? " details-pane__scroll pane-editor__body" : ""}`} inert={asking}>
    {session?.blocker ? <p className="editing-notice" role="alert">{session.blocker}</p> : null}
    {readOnly ? <fieldset disabled className="editing-fields-reset">{children}</fieldset> : children}
  </div>;
  const alert = readOnly ? <div ref={alertRef} className="editing-discard" role="alert">{unresolved
    ? <><strong>{unknownCopy.title}</strong><p>{unknownCopy.message}</p>{checkError}
      <div className="editing-actions">{reloadButton}<button type="button" className="tool-button danger-action" disabled={reloading} onClick={onClose}>{leaveLabel}</button></div></>
    : <><strong>Edit has ended</strong><p>Your name changed or was cleared, so this draft cannot be saved. Copy what you need, then discard it.</p>
      {copied ? <p role="status">{copied.message}</p> : null}
      {copied?.text ? <textarea readOnly rows={6} aria-label="Entered values" value={copied.text} /> : null}
      <div className="editing-actions"><button type="button" className="tool-button primary-action" onClick={() => void copyValues()}>Copy entered values</button>
        <button type="button" className="tool-button danger-action" onClick={onClose}>Discard changes</button></div></>}</div>
    : asking && session?.uncertain ? <div className="editing-discard" role="alert"><strong>{unknownCopy.title}</strong><p>{unknownCopy.message}</p>{checkError}
      <div className="editing-actions">{reloadButton}<button type="button" className="tool-button danger-action" disabled={reloading} onClick={discard}>{leaveLabel}</button>
        <button type="button" className="tool-button primary-action" autoFocus disabled={reloading} onClick={keepEditing}>Keep editing</button>
        <button type="button" className="tool-button" disabled={reloading} onClick={retry}>{guardActionLabel("retry")}</button></div></div>
    : asking ? <div className="editing-discard" role="alert"><strong>Discard unsaved changes?</strong><p>Your saved project will stay as it is.</p>
    <div className="editing-actions"><button type="button" className="tool-button primary-action" autoFocus onClick={keepEditing}>Keep editing</button>
      <button type="button" className="tool-button danger-action" onClick={discard}>Discard changes</button></div></div> : null;
  const footer = <footer role="none" className={`editing-dialog-footer${inPane ? " details-pane__footer pane-editor__footer" : ""}`} inert={asking}><span className="editing-footer-note">{footerNote ?? "Nothing changes until you save."}</span>
    {readOnly ? null : <div className="editing-footer-actions">{secondaryActions}<button type="button" className={primaryAction || secondaryActions ? "tool-button" : "tool-button primary-action"} disabled={busy} onClick={() => requestClose()}>{cancelLabel}</button>{primaryAction}</div>}
    {footerAnnouncement !== undefined ? <span className="sr-only" role="status">{footerAnnouncement}</span> : null}</footer>;
  const status = <span className="sr-only" role="status">{busy ? busyLabel : ""}</span>;
  if (inPane) return <section ref={ref} className="pane-editor" data-editor-root="" data-navigation-form={navigationForm} data-size={size} aria-labelledby={titleId} onClickCapture={clearClickPreviewOrigin}
    onKeyDown={event => {
      editorKey(event);
      // Escape order (ADR-075 §5.4): field help and menus handle it first; then the confirmation (Keep editing),
      // then the editor's cancel request. The pane itself never closes over an editor on Escape.
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      if (asking) keepEditing(); else requestClose();
    }}>
    <header className="pane-editor__header" inert={asking}><span className="editing-eyebrow">{eyebrow}</span><h2 id={titleId} tabIndex={-1}>{title}</h2></header>
    {status}{body}{alert}{footer}
  </section>;
  return <dialog ref={ref as RefObject<HTMLDialogElement>} className="editing-dialog" data-editor-root="" data-navigation-form={navigationForm} data-size={size} aria-label={title}
    onClickCapture={clearClickPreviewOrigin} onKeyDown={editorKey}
    onCancel={event => { event.preventDefault(); requestClose(); }}>
    <header role="none" className="editing-dialog-header" inert={asking}><div><span className="editing-eyebrow">{eyebrow}</span><h2>{title}</h2></div>
      <button type="button" className="icon-button" aria-label="Close editor" disabled={busy && !readOnly} onClick={() => requestClose()}><X size={19} /></button></header>
    {status}{body}{alert}{footer}
  </dialog>;
}

export function RequiredMarker() { return <span className="required-marker" aria-hidden="true">*</span>; }

export function Field({ required, label, children, help, wide = false, hideLabel = false, helpKey, path, aliases, error, width }: {
  required?: boolean;
  width?: "hours" | "percent" | "weight" | "select-md" | "select-lg";
  label: string; children?: ReactNode; helpKey?: FieldHelpId; help?: string; wide?: boolean; hideLabel?: boolean; path?: ValidationPath; aliases?: ValidationPath[]; error?: string | null;
}) {
  // Keep the input as the label's control; the help button must be its sibling.
  const controlId = useId();
  const helpId = useId();
  const errorId = useId();
  const isRequired = required ?? Children.toArray(children).some(child => isValidElement<{ required?: boolean }>(child) && child.props.required === true);
  const issues = useFieldErrors(path, aliases);
  const messages = [...issues.map(issue => plainMessage(issue.message)), ...(error ? [error] : [])];
  return <div className={`editing-field${width ? ` field-${width}` : ""}${wide ? " editing-field-wide" : ""}${hideLabel ? " editing-field-hidden-label" : ""}`}><div className="field-label-row"><label htmlFor={controlId}><span className={hideLabel ? "sr-only" : undefined}>{label}{isRequired ? <RequiredMarker /> : null}</span></label>{helpKey ? <FieldHelp id={helpKey} label={label} /> : null}</div>{Children.map(children, child => {
    if (!isValidElement(child) || (!["input", "select", "textarea"].includes(String(child.type)) && child.type !== NumericInput)) return child;
    const control = child as ReactElement<{ id?: string; "aria-label"?: string; "aria-describedby"?: string; "aria-invalid"?: boolean | "true" | "false" | "grammar" | "spelling"; "data-validation-paths"?: string }>;
    const descriptions = [control.props["aria-describedby"], help ? helpId : undefined, messages.length ? errorId : undefined].filter(Boolean).join(" ");
    return cloneElement(control, { id: controlId, "aria-label": control.props["aria-label"] ?? label, "aria-describedby": descriptions || undefined,
      "aria-invalid": messages.length ? true : control.props["aria-invalid"],
      "data-validation-paths": messages.length ? JSON.stringify([path, ...(aliases ?? [])]) : undefined });
  })}{help ? <small id={helpId}>{help}</small> : null}
    {messages.length ? <small id={errorId} className="editing-error">{messages.join(" ")}</small> : null}</div>;
}

/** Array/row-level issues stay on their group, never on an unrelated control. */
export function ValidationGroup({ label, path, aliases, children }: { label: string; path: ValidationPath; aliases?: ValidationPath[]; children?: ReactNode }) {
  const errorId = useId();
  const issues = useFieldErrors(path, aliases);
  return <div role="group" aria-label={label} data-validation-invalid={issues.length ? "true" : undefined}
    aria-describedby={issues.length ? errorId : undefined} tabIndex={issues.length ? -1 : undefined}
    data-validation-paths={issues.length ? JSON.stringify([path, ...(aliases ?? [])]) : undefined}>
    {children}{issues.length ? <p id={errorId} className="editing-error">Validation error: {issues.map(issue => plainMessage(issue.message)).join(" ")}</p> : null}
  </div>;
}

export function focusAfterRowRemoval(button: HTMLButtonElement, rowSelector: string, index: number) {
  const list = button.closest(rowSelector)?.parentElement?.parentElement;
  requestAnimationFrame(() => {
    if (!list?.isConnected) return;
    const rows = list.querySelectorAll(rowSelector);
    const row = rows[Math.min(index, rows.length - 1)];
    const control = row?.querySelector<HTMLElement>('input:not(:disabled), select:not(:disabled), textarea:not(:disabled)')
      ?? list.querySelector<HTMLButtonElement>('button:not(:disabled)');
    control?.focus();
  });
}

export function EditSection({ title, children, note, noteId }: { title: string; children: ReactNode; note?: string; noteId?: string }) {
  return <section className="editing-section"><h3>{title}</h3>{note ? <p id={noteId} className="detail-note">{note}</p> : null}{children}</section>;
}

export function EditorError({ error, id }: { error: Error | null; id?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!error || !ref.current) return;
    const container = ref.current.closest("form") ?? ref.current.closest<HTMLElement>("[data-editor-root]");
    const paths = error instanceof EditingRequestError && [400, 422].includes(error.status)
      ? (error.failure.details?.issues ?? []).map(issue => JSON.stringify(editorIssuePath(issue, error.failure))) : [];
    const invalid = Array.from(container?.querySelectorAll<HTMLElement>('[aria-invalid="true"]:not(:disabled), [data-validation-invalid="true"]') ?? [])
      .find(element => (JSON.parse(element.dataset.validationPaths ?? "[]") as ValidationPath[]).some(path => paths.includes(JSON.stringify(path))));
    (invalid ?? ref.current).focus();
    return () => {
      // Reload/reapply removes the focused conflict action. Keep keyboard users
      // in the editor when that removal otherwise drops focus onto the page.
      if (container?.isConnected && document.activeElement === document.body) {
        container.querySelector<HTMLElement>('input:not(:disabled), select:not(:disabled), textarea:not(:disabled)')?.focus();
      }
    };
  }, [error]);
  if (!error) return null;
  const issues = error instanceof EditingRequestError ? error.failure.details?.issues : undefined;
  return <div ref={ref} id={id} className="editing-error" role="alert" tabIndex={-1}><p>{error.message}</p>{issues?.length ? <ul>{issues.map((issue, index) => <li key={index} data-issue-path={JSON.stringify(issue.path)}>{plainMessage(calculatorMessage(issue.message, error instanceof EditingRequestError ? typeof error.failure.details?.calculationCode === "string" ? error.failure.details.calculationCode : error.failure.code : undefined))}</li>)}</ul> : null}</div>;
}
