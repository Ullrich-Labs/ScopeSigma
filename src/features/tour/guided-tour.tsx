"use client";
import { recordAction } from "@/features/diagnostics/capture";
import { plainError } from "@/shared/plain-language";

import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { findTourTarget, openMenuRects, placeTourCard, tourAdvanceSatisfied, tourClearArea, type TourRect } from "./tour-dom";
import { tourSteps, type TourStep } from "./tour-steps";
import { USER_MANUAL_PATH } from "@/shared/user-manual";
import { recoverTour, restoreTour, serializeTour, startTour, tourRecord, tourStorageKey, transitionTour, tourActionComplete, type TourEvent, type TourRun } from "./tour-state";
import { NameDialog, useCurrentActor } from "@/features/attribution/your-name";
import { browserActorHeaders } from "@/features/attribution/browser-actor";

function StartDialog({ onClose, onStart }: { onClose: () => void; onStart: (project: { projectId: string; code: string }) => Promise<void> }) {
  const ref = useRef<HTMLDialogElement>(null);
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog?.showModal(); recordAction("dialog.opened");
    return () => { dialog?.close(); if (opener?.isConnected) opener.focus({ preventScroll: true }); };
  }, []);
  const create = async () => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(null);
    try {
      const response = await fetch("/api/tour/practice-projects", { method: "POST", headers: { "Content-Type": "application/json", ...browserActorHeaders() }, body: "{}", cache: "no-store" });
      const value = await response.json();
      if (!response.ok) throw new Error(plainError(value.error, response.status, "The practice project could not be created."));
      await onStart(value);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "The tour could not start."); }
    finally { inFlight.current = false; setBusy(false); }
  };
  return <dialog ref={ref} className="backup-dialog tour-start-dialog" aria-label="Start guided tour" onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header role="none"><h2>Start guided tour</h2></header><div className="backup-dialog-body">
      <p>This creates a practice project (<strong>Guided tour practice · synthetic</strong>) with a starting baseline called Tour start. You will try the real scope, editing, staffing, baseline and backup controls on safe sample data.</p>
      <p>Practice projects start hidden from the project list. Turn on Show hidden projects in the project switcher to find them again. An admin can permanently delete hidden projects on the Super admin page with the admin password. Starting a new tour creates a separate practice project.</p>
      <p>You can skip any step. At the end you can download a personal walkthrough record (it is for your own notes, not formal release sign-off). Tour progress is kept only in this browser tab.</p>
      {busy ? <p role="status">Creating the practice project and start baseline…</p> : null}{error ? <p role="alert">{error}</p> : null}
    </div><footer role="none"><button className="tool-button" disabled={busy} onClick={onClose}>Cancel</button><button className="tool-button primary-action" disabled={busy} onClick={() => void create()}>Create practice project and start</button></footer>
  </dialog>;
}

function TourPanel({ run, step, paused, host, send, revisitReady, resume, close, storageWarning, confirming, onConfirming, recoveryNotice }: {
  run: TourRun; step: TourStep; paused: boolean; host: HTMLElement; send: (event: TourEvent) => void;
  /** The step was reached with Back and its result is already shown: Next continues (R3 follow-up c). */
  revisitReady: boolean; resume: () => void; close: () => void; storageWarning: boolean; confirming: boolean; onConfirming: (value: boolean) => void; recoveryNotice: boolean;
}) {
  const ref = useRef<HTMLElement>(null);
  const [rect, setRect] = useState<TourRect | null>(null);
  const [missing, setMissing] = useState(false);
  const confirmExit = confirming, setConfirmExit = onConfirming;
  const exitOpener = useRef<HTMLElement | null>(null);
  const finished = run.phase === "finished" || run.phase === "exited";
  const positioned = rect !== null;
  useEffect(() => {
    const panel = ref.current;
    panel?.showPopover();
    return () => { if (panel?.matches(":popover-open")) panel.hidePopover(); };
  }, [host]);
  useEffect(() => {
    if (finished && positioned) ref.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
  }, [finished, positioned]);
  useEffect(() => {
    if (!positioned) return;
    if (confirmExit) {
      exitOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
    } else if (exitOpener.current?.isConnected) { exitOpener.current.focus({ preventScroll: true }); exitOpener.current = null; }
  }, [confirmExit, positioned]);
  useEffect(() => {
    const handle = (event: KeyboardEvent) => {
      // Open confirmations are inner layers (ADR-075 §5.4): the editor guard dialog and a pane editor's inline
      // discard confirmation handle their own Escape (Keep editing) before the tour asks to exit.
      if (event.key === "Escape" && (document.querySelector("dialog.editor-guard-dialog[open]")
        || (event.target instanceof Element && event.target.closest(".pane-editor .editing-discard")))) return;
      if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); setConfirmExit(true); }
    };
    document.addEventListener("keydown", handle, true);
    return () => document.removeEventListener("keydown", handle, true);
  }, [setConfirmExit]);
  useEffect(() => {
    let highlighted: HTMLElement | null = null, previousDescription: string | null = null;
    let scrolled: HTMLElement | null = null;
    const clear = () => {
      if (!highlighted) return;
      highlighted.classList.remove("tour-highlight");
      if (previousDescription === null) highlighted.removeAttribute("aria-describedby"); else highlighted.setAttribute("aria-describedby", previousDescription);
      highlighted = null;
    };
    const update = () => {
      const panel = ref.current;
      if (!panel) return;
      const target = !confirmExit && !paused && !finished ? findTourTarget(step.target) : null;
      if (highlighted !== target) {
        clear(); highlighted = target; previousDescription = target?.getAttribute("aria-describedby") ?? null;
        target?.classList.add("tour-highlight");
        target?.setAttribute("aria-describedby", [previousDescription, "tour-instruction"].filter(Boolean).join(" "));
      }
      if (target && target !== scrolled) { target.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }); scrolled = target; }
      const targetBounds = target?.getBoundingClientRect();
      // Keep an open app-bar menu clear as well as the target (D-137 menu steps).
      const bounds = targetBounds ? tourClearArea(targetBounds, openMenuRects()) : undefined;
      // Measure the card's full height without lifting its cap: lifting it clamps the card's own scroll to the top,
      // which moved Next out of view on every tick at the compact height and could lose a click (#778).
      const borders = (() => { const style = getComputedStyle(panel); return parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth); })();
      const fullHeight = Math.min(panel.scrollHeight + borders, innerHeight - 16);
      let maxHeight = "calc(100dvh - 16px)";
      let size = { width: panel.getBoundingClientRect().width, height: fullHeight };
      let position = bounds ? placeTourCard(bounds, size, { width: innerWidth, height: innerHeight }) : null;
      if (bounds && !position) {
        // Keep all controls reachable by scrolling the card when a large field
        // leaves less vertical room. Never place the card over a real target.
        const room = Math.max(1, Math.max(bounds.y, innerHeight - bounds.y - bounds.height) - 20);
        // Apply the cap and measure the rendered border box: padding and borders keep the card taller than a tiny cap,
        // and placing a hypothetical height could cover the target. Lowering the cap keeps a valid scroll position.
        maxHeight = `${room}px`;
        if (panel.style.maxHeight !== maxHeight) panel.style.maxHeight = maxHeight;
        const capped = panel.getBoundingClientRect();
        size = { width: capped.width, height: capped.height };
        position = placeTourCard(bounds, size, { width: innerWidth, height: innerHeight });
      }
      if (panel.style.maxHeight !== maxHeight) panel.style.maxHeight = maxHeight;
      // Read targets stay compact too. If a future target consumes the
      // viewport, keep the card hidden until it has a separate position.
      if (bounds && !position) { setRect(null); return; }
      // Without a target the card waits in a corner, but never over a details-pane footer (its Save, Use and
      // continue or Cancel must stay reachable; D-137 slice 8): it sits just above that footer instead. Nor does it
      // cover the focused control the user is working with (for example the Change Set chooser's radio that an edit
      // action opened first in the full-width view; R2 review 2026-11-06): it goes beside that control when it can.
      const viewport = { width: innerWidth, height: innerHeight };
      const footer = !bounds ? document.querySelector<HTMLElement>("#details-pane .details-pane__footer")?.getBoundingClientRect() : undefined;
      const active = !bounds && document.activeElement instanceof HTMLElement && document.activeElement !== document.body
        && !document.activeElement.closest("[data-tour-overlay]") ? document.activeElement.getBoundingClientRect() : undefined;
      const focused = active && active.width > 0 && active.height > 0 ? active : undefined;
      const overlaps = (card: TourRect, area: TourRect | undefined) => !!area && area.width > 0
        && card.x < area.x + area.width && card.x + card.width > area.x && card.y < area.y + area.height && card.y + card.height > area.y;
      const keepsClear = (card: TourRect | null) => card && !overlaps(card, footer) && !overlaps(card, focused) ? card : null;
      const beside = focused ? keepsClear(placeTourCard(focused, size, viewport)) : null;
      const aboveFooter = footer && footer.width > 0 ? keepsClear(placeTourCard(footer, size, viewport)) : null;
      const corner = { x: Math.max(8, innerWidth - size.width - 16), y: Math.max(8, innerHeight - size.height - 16), width: size.width, height: size.height };
      const topCorner = { ...corner, y: 8 };
      const next = position ?? aboveFooter ?? beside ?? keepsClear(corner) ?? keepsClear(topCorner) ?? corner;
      setRect(current => current?.x === next.x && current.y === next.y && current.width === next.width && current.height === next.height ? current : next);
      setMissing(!target && !paused && !finished);
      // A target may have been scrolled by the user since the previous tick.
      if (target && targetBounds && (targetBounds.bottom < 0 || targetBounds.top > innerHeight)) scrolled = null;
    };
    update(); const timer = window.setInterval(update, 150);
    window.addEventListener("resize", update); document.addEventListener("scroll", update, true);
    return () => { clear(); clearInterval(timer); window.removeEventListener("resize", update); document.removeEventListener("scroll", update, true); };
  }, [step, paused, finished, host, confirmExit]);
  const download = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(tourRecord(run), null, 2)], { type: "application/json" }));
    const link = document.createElement("a"); link.href = url; link.download = `${run.code}-tour-record.json`; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return <section ref={ref} popover="manual" role="region" aria-label={finished ? "Guided tour record" : "Guided tour step"} data-tour-overlay="true" data-step-id={step.id}
    className="tour-popover" style={{ left: rect?.x ?? 8, top: rect?.y ?? 8, visibility: rect ? "visible" : "hidden" }}>
    {confirmExit && !finished ? <><h2>Exit guided tour?</h2><p>Your saved practice edits will stay in the practice project. Any unfinished steps will be marked in the tour record.</p><div className="tour-controls"><button className="tool-button" onClick={() => setConfirmExit(false)}>Keep touring</button><button className="tool-button" onClick={() => { setConfirmExit(false); send({ type: "exit" }); }}>Confirm exit tour</button></div></>
      : finished ? <><h2>{run.phase === "finished" ? "Guided tour complete" : "Guided tour ended"}</h2>
        <p>{run.steps.filter(step => step.status === "completed").length} completed · {run.steps.filter(step => step.status === "skipped").length} skipped · {run.steps.filter(step => step.status === "pending").length} unfinished</p>
        <p>{Math.round(tourRecord(run).durationMs / 1000)} seconds · {run.code}. Personal walkthrough record only, not an automated test.</p>
        <p>For your own project, open Help (?) › <a href={USER_MANUAL_PATH} target="_blank" rel="noopener">User manual<span className="sr-only"> (new tab)</span></a>.</p>
        <details className="tour-results"><summary>Step results</summary><ol>{run.steps.map((entry, index) => <li key={entry.id}>{tourSteps[index]!.title}: {entry.status} ({entry.ms} ms)</li>)}</ol></details>
        <div className="tour-controls"><button className="tool-button" onClick={download}>Download tour record</button><button className="tool-button" onClick={close}>Close tour</button></div></>
        : paused ? <><h2>Guided tour paused</h2><p>Switch back to {run.code} to continue. The tour only tracks steps inside this practice project.</p><div className="tour-controls"><button className="tool-button" onClick={resume}>Return to practice project</button><button className="tool-button" onClick={() => setConfirmExit(true)}>Exit tour</button></div></>
          : <><p className="tour-progress">Use case {step.useCase} of 5 · Step {run.index + 1} of {tourSteps.length}</p>
            <h2>{step.title}</h2>{recoveryNotice ? <p className="tour-missing">Resumed from the last safe step. Your earlier progress is kept, but you will need to re-enter any unsaved edits.</p> : null}<p id="tour-instruction">{step.body}</p><p className="tour-target-label">Outlined control: {step.target.by === "role" ? step.target.displayName ?? step.target.name : step.target.name}</p>
            {revisitReady ? <p className="tour-missing">This step is already done. Choose Next to continue.</p>
              : missing ? <p className="tour-missing">Looking for this button or field. If you reloaded or skipped an earlier step, click Back to reopen the right view or editor. Unsaved edits are not restored.</p> : null}
            <div className="tour-controls"><button className="tool-button" disabled={run.index === 0} onClick={() => send({ type: "back" })}>Back</button>
              {step.advance === "next" ? <button className="tool-button" onClick={() => send({ type: "next" })}>Next</button>
                : revisitReady ? <button className="tool-button" onClick={() => send({ type: "action" })}>Next</button> : null}
              <button className="tool-button" onClick={() => send({ type: "skip" })}>Skip step</button><button className="tool-button" onClick={() => setConfirmExit(true)}>Exit tour</button></div></>}
    {storageWarning ? <p role="alert">This browser cannot save tour progress across reloads. Keep this tab open until you finish.</p> : null}
    <span className="sr-only" aria-live="polite" aria-atomic="true">{finished ? "Tour ended. Download your tour record." : paused ? `Tour paused. Select ${run.code}.` : `Step ${run.index + 1}. ${step.title}. ${step.body}${revisitReady ? " This step is already done. Choose Next to continue." : ""}`}</span>
  </section>;
}

/** What the Help menu needs to offer the tour (D-137 moved the launcher from the header into the Help menu). */
export interface GuidedTourLauncher { start: () => void; canStart: boolean; running: boolean }

export function GuidedTour({ enabled, projectId, onSelectProject, guard = intent => intent(), returnFocus, children }: { enabled: boolean; projectId: string | null; onSelectProject: (id: string, mode?: "daily" | "baselines") => Promise<void>;
  /** Starting or resuming the tour leaves an open editor, so it asks the editor guard first (ADR-075). */
  guard?: (intent: () => void) => void;
  /** Receives focus when the start dialog or the finished tour closes (the Help menu trigger). */
  returnFocus?: RefObject<HTMLElement | null>;
  /** Renders the launcher. The tour itself stays mounted while its launcher menu opens and closes. */
  children: (launcher: GuidedTourLauncher) => ReactNode }) {
  const actor = useCurrentActor();
  const [naming, setNaming] = useState(false);
  const [starting, setStarting] = useState(false), [run, setRun] = useState<TourRun | null>(null);
  const [host, setHost] = useState<HTMLElement | null>(null), [storageWarning, setStorageWarning] = useState(false);
  const observed = useRef({ key: "", action: false });
  const [confirming, setConfirming] = useState(false), [recoveryNotice, setRecoveryNotice] = useState(false);
  // A step reached with Back must not auto-complete from a notice left by its earlier pass.
  const arrivedByBack = useRef(false);
  const [revisitReady, setRevisitReady] = useState(false);
  const send = useCallback((event: TourEvent) => { arrivedByBack.current = event.type === "back"; setRevisitReady(false); setRecoveryNotice(false); setRun(current => current ? transitionTour(current, event, Date.now()) : null); }, []);
  useEffect(() => {
    let active = true;
    queueMicrotask(async () => {
      if (!active) return;
      try {
        const stored = restoreTour(sessionStorage.getItem(tourStorageKey));
        if (stored) {
          const recovered = recoverTour(stored, Date.now());
          if (["running", "paused"].includes(stored.phase)) await onSelectProject(stored.projectId, tourSteps[recovered.index]!.id === "baseline-a" ? "baselines" : "daily");
          if (active) { setRun(recovered); setRecoveryNotice(recovered.phase === "running"); }
        }
      } catch { setStorageWarning(true); }
    });
    return () => { active = false; };
  }, [onSelectProject]);
  useEffect(() => {
    if (!run) return;
    try { sessionStorage.setItem(tourStorageKey, serializeTour(run)); } catch { queueMicrotask(() => setStorageWarning(true)); }
  }, [run]);
  const step = run ? tourSteps[run.index]! : null;
  const paused = !!run && (run.phase === "paused" || projectId !== run.projectId);
  useEffect(() => {
    if (!run || !step) return;
    const observationKey = `${projectId}/${run.projectId}/${step.id}`;
    if (observed.current.key !== observationKey) observed.current = { key: observationKey, action: false };
    const update = () => {
      // Only a modal dialog makes the page inert, so only a modal hosts the overlay. The docked details pane is
      // a non-modal region in the page (ADR-075 §3.3) and needs no special host.
      setHost(Array.from(document.querySelectorAll<HTMLElement>("dialog:modal")).at(-1) ?? document.body);
      if (run.phase !== "running") return;
      if (projectId !== run.projectId) { if (projectId) send({ type: "pause" }); return; }
      if (confirming || step.advance === "next") { setRevisitReady(false); return; }
      const advance = step.advance;
      const met = tourAdvanceSatisfied(advance, findTourTarget(step.target));
      // A step reached with Back whose result is already on screen offers Next instead of completing by itself, so
      // Back stays usable and the tour never dead-ends where its control is hidden (compact full-width pane; R3 c).
      setRevisitReady(arrivedByBack.current && advance.action === "click" && advance.acceptCompleted === true && met);
      if (tourActionComplete(advance, observed.current.action, met, !arrivedByBack.current)) { observed.current.action = false; send({ type: "action" }); }
    };
    const action = (event: Event) => {
      if (confirming || paused || run.phase !== "running" || step.advance === "next") return;
      const expected = step.advance.action === "click" ? "click" : step.advance.action === "fill" ? "input" : "change";
      const target = findTourTarget(step.target);
      if ((event.type === expected || (step.advance.action === "select" && ["click", "keydown"].includes(event.type))) && target && event.target instanceof Node && target.contains(event.target)) observed.current.action = true;
    };
    document.addEventListener("click", action, true); document.addEventListener("input", action, true); document.addEventListener("change", action, true); document.addEventListener("keydown", action, true);
    const timer = window.setInterval(update, 100); update();
    return () => { clearInterval(timer); document.removeEventListener("click", action, true); document.removeEventListener("input", action, true); document.removeEventListener("change", action, true); document.removeEventListener("keydown", action, true); };
  }, [run, step, projectId, paused, send, confirming]);
  const close = () => {
    setRun(null); setConfirming(false); try { sessionStorage.removeItem(tourStorageKey); } catch { /* Already reported while running. */ }
    (document.querySelector<HTMLElement>("dialog:modal button") ?? returnFocus?.current)?.focus({ preventScroll: true });
  };
  const start = () => {
    if (run || !enabled) return;
    guard(() => { if (actor) setStarting(true); else setNaming(true); });
  };
  return <>{children({ start, canStart: enabled && !run, running: !!run })}
    {naming ? <NameDialog initialProfile={actor} onClose={() => setNaming(false)} onSaved={() => { setNaming(false); setStarting(true); }} /> : null}
    {starting ? <StartDialog onClose={() => { setStarting(false); returnFocus?.current?.focus(); }} onStart={async project => {
      await onSelectProject(project.projectId);
      setRun(startTour(project, Date.now(), { width: innerWidth, height: innerHeight })); setStarting(false);
    }} /> : null}
    {run && step && host ? createPortal(<TourPanel run={run} step={step} paused={paused} host={host} send={send} revisitReady={revisitReady} storageWarning={storageWarning} confirming={confirming} onConfirming={setConfirming} recoveryNotice={recoveryNotice}
      resume={() => guard(() => {
        const recovered = recoverTour(run, Date.now());
        void onSelectProject(run.projectId, tourSteps[recovered.index]!.id === "baseline-a" ? "baselines" : "daily").then(() => { setRun(recovered); setRecoveryNotice(true); });
      })} close={close} />, host) : null}
  </>;
}
