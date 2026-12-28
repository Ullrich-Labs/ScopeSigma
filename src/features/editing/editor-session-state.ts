/**
 * Pure editor-session and transition-guard rules (D-137 / ADR-075 decision 4).
 *
 * The workspace holds at most one editor session. Every path that leaves or
 * replaces that editor asks the guard first. The guard never saves: it either
 * lets the transition continue, blocks it while an operation runs, or asks the
 * user. A save with an unknown outcome is never offered a plain discard.
 */

/** What one part of the active editor (frame, save hook, numeric control, preview) reports. */
export interface EditorReport {
  /** The domain draft differs from its captured base. */
  dirty?: boolean;
  /** A control holds entered text that the draft does not contain yet, such as a cleared whole-number field. */
  unsavedInput?: boolean;
  /** A save, preview or reload is running. */
  busy?: boolean;
  /** Visible reason shown when a transition is blocked, for example "Saving…". */
  busyReason?: string;
  /** A save was sent but its response was lost, so it may already have been recorded. */
  uncertain?: boolean;
  /** The project was reloaded after that unknown outcome, so the user could check it. */
  uncertainChecked?: boolean;
}

export interface EditorSessionStatus {
  /** The draft or a control holds work that leaving would lose. */
  unsaved: boolean;
  unsavedInput: boolean;
  pending: boolean;
  busyReason: string | null;
  uncertain: boolean;
  /** Every unknown outcome has been checked after a reload (retry stays available). */
  uncertainChecked: boolean;
}

export const cleanSessionStatus: EditorSessionStatus = Object.freeze({ unsaved: false, unsavedInput: false, pending: false, busyReason: null, uncertain: false, uncertainChecked: false });

export function aggregateReports(reports: Iterable<EditorReport>): EditorSessionStatus {
  let dirty = false, unsavedInput = false, pending = false, uncertain = false, unchecked = false, busyReason: string | null = null;
  for (const report of reports) {
    dirty ||= !!report.dirty;
    unsavedInput ||= !!report.unsavedInput;
    if (report.uncertain) { uncertain = true; unchecked ||= !report.uncertainChecked; }
    if (report.busy) { pending = true; busyReason ??= report.busyReason ?? null; }
  }
  return { unsaved: dirty || unsavedInput, unsavedInput, pending, busyReason, uncertain, uncertainChecked: uncertain && !unchecked };
}

export function sameSessionStatus(a: EditorSessionStatus, b: EditorSessionStatus) {
  return a.unsaved === b.unsaved && a.unsavedInput === b.unsavedInput && a.pending === b.pending
    && a.busyReason === b.busyReason && a.uncertain === b.uncertain && a.uncertainChecked === b.uncertainChecked;
}

/**
 * Prompts of the guard dialog:
 * - `blocked`: an operation runs; the transition waits and the reason is shown.
 * - `uncertain`: a save outcome is unknown.
 * - `discard`: unsaved changes.
 * - `actor-changed`: the session is read-only after a profile loss or change and a
 *   save is pending or unknown; nothing is replayed under another actor.
 */
export type GuardPromptKind = "blocked" | "uncertain" | "discard" | "actor-changed";
export type GuardDecision = { kind: "proceed"; endsSession: boolean } | { kind: "prompt"; prompt: GuardPromptKind };

/** The session facts a guard decision needs. */
export interface SessionFacts { active: boolean; readOnly: boolean }

/**
 * Decide a transition that leaves or replaces the editor.
 * Order matters: a read-only session with a pending or unknown save offers only the
 * check, a running operation blocks next, an unknown save outcome is never treated as
 * an ordinary dirty draft, and only then do unsaved changes ask.
 */
export function decideTransition(session: SessionFacts | boolean, status: EditorSessionStatus): GuardDecision {
  const { active, readOnly } = typeof session === "boolean" ? { active: session, readOnly: false } : session;
  if (!active) return { kind: "proceed", endsSession: false };
  if (readOnly && (status.pending || status.uncertain)) return { kind: "prompt", prompt: "actor-changed" };
  if (status.pending) return { kind: "prompt", prompt: "blocked" };
  if (status.uncertain) return { kind: "prompt", prompt: "uncertain" };
  if (status.unsaved) return { kind: "prompt", prompt: "discard" };
  return { kind: "proceed", endsSession: true };
}

/** What happens to an open session when the browser profile changes. */
export type ActorChangeOutcome = "keep" | "end" | "read-only";

/**
 * The session is bound to the actor that started it (D-097, D-100). A lost or
 * different profile ends Edit. An editor with unsaved work, or a pending or unknown
 * save, stays open read-only (Discard only, or Reload and check / Leave without
 * checking); a clean editor closes. Nothing is replayed under another actor.
 */
export function actorChangeOutcome(sessionActorKey: string | null, currentActorKey: string | null, status: EditorSessionStatus): ActorChangeOutcome {
  if (sessionActorKey === null || sessionActorKey === currentActorKey) return "keep";
  return status.unsaved || status.pending || status.uncertain ? "read-only" : "end";
}

/** A profile change ends Edit: a lost key or a different key, never a first-time name. */
export function endsEdit(previousActorKey: string | null, currentActorKey: string | null) {
  return previousActorKey !== null && previousActorKey !== currentActorKey;
}

/** Leaving the page asks while work would be lost or a save is unresolved. */
export function protectsUnload(sessionActive: boolean, status: EditorSessionStatus) {
  return sessionActive && (status.unsaved || status.uncertain || status.pending);
}

/**
 * Phases of a prompt: asking; reloading; checked after a reload; reload failed;
 * `finished` when a blocking operation ended; `resolved` when a pending or unknown
 * save settled while the prompt was open.
 */
export type GuardPhase = "ask" | "reloading" | "checked" | "reload-failed" | "finished" | "resolved";
export type GuardAction = "keep" | "discard" | "retry" | "reload" | "leave" | "continue" | "close";

/** First phase of a prompt: an unknown outcome already checked after a reload opens as checked. */
export function initialPhase(prompt: GuardPromptKind, status: EditorSessionStatus): GuardPhase {
  return (prompt === "uncertain" || prompt === "actor-changed") && status.uncertainChecked ? "checked" : "ask";
}

/**
 * Actions the guard dialog offers, in D-135 footer order (secondary → cancel → primary).
 * An unknown outcome never offers a plain discard: Retry save is primary and stays
 * available after a reload, Reload and check and Leave without checking are explicit,
 * dismissing keeps editing. A read-only session never retries under another actor.
 */
export function guardActions(prompt: GuardPromptKind, phase: GuardPhase = "ask"): GuardAction[] {
  if (prompt === "discard") return ["keep", "discard"];
  if (phase === "resolved") return ["close"];
  if (prompt === "blocked") return phase === "finished" ? ["keep", "continue"] : ["keep"];
  if (prompt === "actor-changed") return ["reload", "leave"];
  return ["reload", "leave", "keep", "retry"];
}

export function guardActionLabel(action: GuardAction, phase: GuardPhase = "ask", reloading = false): string {
  if (action === "reload") return reloading ? "Reloading…" : "Reload and check";
  // After a successful reload the user could check, so leaving is an informed discard.
  if (action === "leave") return phase === "checked" ? "Discard and continue" : "Leave without checking";
  return { keep: "Keep editing", discard: "Discard and continue", retry: "Retry save", continue: "Continue", close: "Close" }[action];
}

export interface GuardCopy { title: string; message: string }

const leaveWarning = "Leaving will not undo a save if it already went through.";
const actorNote = "Your name changed or was cleared, so Editing ended.";

export function guardCopy(prompt: GuardPromptKind, phase: GuardPhase = "ask", busyReason: string | null = null): GuardCopy {
  if (prompt === "discard") return { title: "Discard unsaved changes?", message: "Your saved project will stay as it is." };
  if (prompt === "blocked") return phase === "finished"
    ? { title: "Operation finished", message: "You can continue now, or keep editing." }
    : { title: "Wait for the current operation", message: `${busyReason ?? "Something is still in progress."} Wait for it to finish, then try again.` };
  const prefix = prompt === "actor-changed" ? `${actorNote} ` : "";
  if (phase === "resolved") return { title: "Save finished", message: `${prefix}The save finished. Its result is shown in the message bar.` };
  if (phase === "reloading") return { title: "Save result unknown", message: `${prefix}Reloading the saved project…` };
  if (phase === "checked") return { title: "Project reloaded", message: `${prefix}Check if your change is now in the project. ${leaveWarning}` };
  if (prompt === "actor-changed") return { title: "Save result unknown", message: `${prefix}Your last save may already have gone through. It will not be retried under a different name. Reload the project to check. ${leaveWarning}` };
  return { title: "Save result unknown", message: `Your last save may already have gone through. Retry the same save, or reload the project to check. ${leaveWarning}` };
}

export interface PromptState { kind: GuardPromptKind; phase: GuardPhase }

/**
 * Re-decide an open prompt after the session status changed, so a prompt never stays
 * stale: a blocked prompt follows the operation's end, and an unknown-outcome prompt
 * follows the save settling. Returns the same object when nothing changes.
 */
export function reconcilePrompt(prompt: PromptState, session: SessionFacts, status: EditorSessionStatus): PromptState {
  if (prompt.phase === "reloading" || prompt.phase === "resolved" || prompt.phase === "finished") return prompt;
  if (prompt.kind === "blocked") {
    if (status.pending) return prompt;
    const decision = decideTransition(session, status);
    return decision.kind === "prompt" ? { kind: decision.prompt, phase: initialPhase(decision.prompt, status) } : { kind: "blocked", phase: "finished" };
  }
  if (prompt.kind === "uncertain" || prompt.kind === "actor-changed") {
    if (status.pending || status.uncertain) {
      // A read-only session keeps the check; a pending retry elsewhere keeps the prompt as is.
      if (prompt.kind === "uncertain" && status.uncertainChecked && prompt.phase === "ask") return { kind: "uncertain", phase: "checked" };
      return prompt;
    }
    if (!session.active) return { kind: prompt.kind, phase: "resolved" };
    const decision = decideTransition(session, status);
    return decision.kind === "prompt" ? { kind: decision.prompt, phase: initialPhase(decision.prompt, status) } : { kind: prompt.kind, phase: "resolved" };
  }
  return prompt;
}
