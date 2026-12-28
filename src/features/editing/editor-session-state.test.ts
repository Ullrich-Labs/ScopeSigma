import { describe, expect, it } from "vitest";
import { EditingRequestError, isUncertainSaveError } from "@/features/editing/api";
import {
  actorChangeOutcome, aggregateReports, cleanSessionStatus, decideTransition, endsEdit, guardActionLabel, guardActions, guardCopy, initialPhase,
  protectsUnload, reconcilePrompt, sameSessionStatus,
  type EditorSessionStatus,
} from "@/features/editing/editor-session-state";

const status = (patch: Partial<EditorSessionStatus>): EditorSessionStatus => ({ ...cleanSessionStatus, ...patch });

describe("editor session reports", () => {
  it("aggregates dirty drafts, unsaved control input, busy reasons and unknown outcomes", () => {
    expect(aggregateReports([])).toEqual(cleanSessionStatus);
    expect(aggregateReports([{ dirty: false }, { unsavedInput: true }])).toEqual(status({ unsaved: true, unsavedInput: true }));
    expect(aggregateReports([{ dirty: true }])).toEqual(status({ unsaved: true }));
    // Only a running part contributes its reason; the first running reason wins.
    expect(aggregateReports([{ busy: false, busyReason: "Saving…" }, { busy: true, busyReason: "Calculating…" }, { busy: true, busyReason: "Saving…" }]))
      .toEqual(status({ pending: true, busyReason: "Calculating…" }));
    expect(aggregateReports([{ busy: true }])).toEqual(status({ pending: true, busyReason: null }));
    expect(aggregateReports([{ uncertain: true }, { dirty: true }])).toEqual(status({ uncertain: true, unsaved: true }));
    // Checked only when every unknown outcome was checked after a reload.
    expect(aggregateReports([{ uncertain: true, uncertainChecked: true }])).toEqual(status({ uncertain: true, uncertainChecked: true }));
    expect(aggregateReports([{ uncertain: true, uncertainChecked: true }, { uncertain: true }])).toEqual(status({ uncertain: true }));
    expect(aggregateReports([{ uncertainChecked: true }])).toEqual(cleanSessionStatus);
  });

  it("compares status by value so unchanged reports never re-render the workspace", () => {
    expect(sameSessionStatus(aggregateReports([{ dirty: true }]), status({ unsaved: true }))).toBe(true);
    expect(sameSessionStatus(status({ pending: true, busyReason: "Saving…" }), status({ pending: true, busyReason: "Calculating…" }))).toBe(false);
  });
});

describe("transition guard", () => {
  it("proceeds at once without a session and ends a clean session", () => {
    expect(decideTransition(false, status({ unsaved: true, pending: true, uncertain: true }))).toEqual({ kind: "proceed", endsSession: false });
    expect(decideTransition(true, cleanSessionStatus)).toEqual({ kind: "proceed", endsSession: true });
  });

  it("blocks while an operation runs, before any other prompt", () => {
    expect(decideTransition(true, status({ pending: true, unsaved: true, uncertain: true }))).toEqual({ kind: "prompt", prompt: "blocked" });
  });

  it("treats an unknown save outcome separately from a dirty draft", () => {
    expect(decideTransition(true, status({ uncertain: true, unsaved: true }))).toEqual({ kind: "prompt", prompt: "uncertain" });
    expect(decideTransition(true, status({ uncertain: true }))).toEqual({ kind: "prompt", prompt: "uncertain" });
  });

  it("asks before discarding unsaved drafts, including half-typed numeric text", () => {
    expect(decideTransition(true, status({ unsaved: true }))).toEqual({ kind: "prompt", prompt: "discard" });
    expect(decideTransition(true, aggregateReports([{ unsavedInput: true }]))).toEqual({ kind: "prompt", prompt: "discard" });
  });

  it("offers only the check for a read-only session with a pending or unknown save", () => {
    const readOnly = { active: true, readOnly: true };
    expect(decideTransition(readOnly, status({ pending: true }))).toEqual({ kind: "prompt", prompt: "actor-changed" });
    expect(decideTransition(readOnly, status({ uncertain: true, unsaved: true }))).toEqual({ kind: "prompt", prompt: "actor-changed" });
    expect(decideTransition(readOnly, status({ unsaved: true }))).toEqual({ kind: "prompt", prompt: "discard" });
    expect(decideTransition(readOnly, cleanSessionStatus)).toEqual({ kind: "proceed", endsSession: true });
  });

  it("offers the ADR-075 choices in footer order and never a plain discard for an unknown outcome", () => {
    expect(guardActions("discard")).toEqual(["keep", "discard"]);
    expect(guardActions("blocked")).toEqual(["keep"]);
    expect(guardActions("blocked", "finished")).toEqual(["keep", "continue"]);
    for (const phase of ["ask", "reloading", "checked", "reload-failed"] as const) {
      const actions = guardActions("uncertain", phase);
      // Retry stays available after a successful or failed reload.
      expect(actions).toEqual(["reload", "leave", "keep", "retry"]);
      expect(actions).not.toContain("discard");
    }
    // After a profile change nothing is replayed: no retry.
    expect(guardActions("actor-changed")).toEqual(["reload", "leave"]);
    expect(guardActions("actor-changed", "checked")).toEqual(["reload", "leave"]);
    expect(guardActions("actor-changed", "resolved")).toEqual(["close"]);
    expect(guardActions("uncertain", "resolved")).toEqual(["close"]);
  });

  it("labels leaving as an informed discard only after a successful reload", () => {
    expect(guardActionLabel("leave")).toBe("Leave without checking");
    expect(guardActionLabel("leave", "reload-failed")).toBe("Leave without checking");
    expect(guardActionLabel("leave", "checked")).toBe("Discard and continue");
    expect(guardActionLabel("retry", "checked")).toBe("Retry save");
    expect(guardActionLabel("reload", "reloading", true)).toBe("Reloading…");
    expect(guardActionLabel("close", "resolved")).toBe("Close");
  });

  it("opens an already checked unknown outcome in its checked phase", () => {
    expect(initialPhase("uncertain", status({ uncertain: true, uncertainChecked: true }))).toBe("checked");
    expect(initialPhase("uncertain", status({ uncertain: true }))).toBe("ask");
    expect(initialPhase("discard", status({ uncertain: true, uncertainChecked: true }))).toBe("ask");
  });

  it("states the busy reason and the cannot-undo warning", () => {
    expect(guardCopy("blocked", "ask", "Saving…").message).toBe("Saving… Wait for it to finish, then try again.");
    expect(guardCopy("blocked").message).toContain("still in progress");
    expect(guardCopy("blocked", "finished").title).toBe("Operation finished");
    expect(guardCopy("discard")).toEqual({ title: "Discard unsaved changes?", message: "Your saved project will stay as it is." });
    for (const kind of ["uncertain", "actor-changed"] as const) {
      expect(guardCopy(kind).message).toContain("Leaving will not undo a save if it already went through.");
      expect(guardCopy(kind, "checked").message).toContain("Leaving will not undo a save if it already went through.");
      expect(guardCopy(kind, "resolved").title).toBe("Save finished");
    }
    expect(guardCopy("actor-changed").message).toContain("not be retried under a different name");
  });
});

describe("prompt reconciliation", () => {
  const active = { active: true, readOnly: false }, ended = { active: false, readOnly: false }, readOnly = { active: true, readOnly: true };

  it("keeps a prompt unchanged while nothing settled, returning the same object", () => {
    const blocked = { kind: "blocked" as const, phase: "ask" as const };
    expect(reconcilePrompt(blocked, active, status({ pending: true }))).toBe(blocked);
    const reloading = { kind: "uncertain" as const, phase: "reloading" as const };
    expect(reconcilePrompt(reloading, active, cleanSessionStatus)).toBe(reloading);
    const discard = { kind: "discard" as const, phase: "ask" as const };
    expect(reconcilePrompt(discard, active, status({ unsaved: true }))).toBe(discard);
  });

  it("re-decides a blocked prompt when its operation ends", () => {
    const blocked = { kind: "blocked" as const, phase: "ask" as const };
    expect(reconcilePrompt(blocked, active, status({ unsaved: true }))).toEqual({ kind: "discard", phase: "ask" });
    expect(reconcilePrompt(blocked, active, status({ uncertain: true }))).toEqual({ kind: "uncertain", phase: "ask" });
    expect(reconcilePrompt(blocked, active, cleanSessionStatus)).toEqual({ kind: "blocked", phase: "finished" });
    expect(reconcilePrompt(blocked, ended, cleanSessionStatus)).toEqual({ kind: "blocked", phase: "finished" });
  });

  it("switches an unknown-outcome or actor-change prompt to resolved when the save settles", () => {
    const check = { kind: "actor-changed" as const, phase: "ask" as const };
    expect(reconcilePrompt(check, readOnly, status({ pending: true }))).toBe(check);
    expect(reconcilePrompt(check, ended, cleanSessionStatus)).toEqual({ kind: "actor-changed", phase: "resolved" });
    // A known failure keeps the read-only draft: the user then decides about the draft.
    expect(reconcilePrompt(check, readOnly, status({ unsaved: true }))).toEqual({ kind: "discard", phase: "ask" });
    const unknown = { kind: "uncertain" as const, phase: "ask" as const };
    expect(reconcilePrompt(unknown, active, status({ uncertain: true, uncertainChecked: true }))).toEqual({ kind: "uncertain", phase: "checked" });
    expect(reconcilePrompt(unknown, active, cleanSessionStatus)).toEqual({ kind: "uncertain", phase: "resolved" });
  });
});

describe("actor binding", () => {
  it("keeps the session for the same actor; a lost or different actor closes a clean editor", () => {
    expect(actorChangeOutcome(null, "b", status({ unsaved: true }))).toBe("keep");
    expect(actorChangeOutcome("a", "a", status({ pending: true }))).toBe("keep");
    expect(actorChangeOutcome("a", null, cleanSessionStatus)).toBe("end");
    expect(actorChangeOutcome("a", "b", cleanSessionStatus)).toBe("end");
  });

  it("keeps unsaved work and pending or unknown saves visible read-only", () => {
    expect(actorChangeOutcome("a", null, status({ unsaved: true }))).toBe("read-only");
    expect(actorChangeOutcome("a", "b", status({ unsaved: true, unsavedInput: true }))).toBe("read-only");
    expect(actorChangeOutcome("a", null, status({ pending: true }))).toBe("read-only");
    expect(actorChangeOutcome("a", "b", status({ uncertain: true }))).toBe("read-only");
  });

  it("ends Edit for a lost or changed key, never for a first-time name", () => {
    expect(endsEdit("a", null)).toBe(true);
    expect(endsEdit("a", "b")).toBe(true);
    expect(endsEdit(null, "a")).toBe(false);
    expect(endsEdit("a", "a")).toBe(false);
    expect(endsEdit(null, null)).toBe(false);
  });
});

describe("page unload", () => {
  it("protects unsaved work, pending saves and unknown outcomes only while a session is open", () => {
    expect(protectsUnload(false, status({ unsaved: true }))).toBe(false);
    expect(protectsUnload(true, cleanSessionStatus)).toBe(false);
    for (const patch of [{ unsaved: true }, { pending: true }, { uncertain: true }]) expect(protectsUnload(true, status(patch))).toBe(true);
  });
});

describe("unknown save outcome", () => {
  it("is any failure without a readable server answer", () => {
    expect(isUncertainSaveError(null)).toBe(false);
    expect(isUncertainSaveError(undefined)).toBe(false);
    expect(isUncertainSaveError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isUncertainSaveError(new SyntaxError("Unexpected token <"))).toBe(true);
    for (const statusCode of [400, 409, 422, 503]) {
      expect(isUncertainSaveError(new EditingRequestError(statusCode, { code: "X", message: "Refused", retryable: false }))).toBe(false);
    }
  });
});
