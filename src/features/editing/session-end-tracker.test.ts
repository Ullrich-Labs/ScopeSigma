import { describe, expect, it } from "vitest";
import { createEndedSessionTracker } from "./session-end-tracker";

describe("ended-session tracker (D-137 R3 follow-up d)", () => {
  it("recognises the just-ended session once, in the same synchronous continuation", () => {
    const tracker = createEndedSessionTracker(() => {});
    tracker.record("editor-session-3");
    expect(tracker.consume("editor-session-3")).toBe(true);
    expect(tracker.consume("editor-session-3")).toBe(false);
  });

  it("never matches another session, and a mismatched call still clears the record", () => {
    const tracker = createEndedSessionTracker(() => {});
    tracker.record("editor-session-3");
    expect(tracker.consume("editor-session-2")).toBe(false);
    expect(tracker.consume("editor-session-3")).toBe(false);
  });

  it("expires after the current task when no endEditing call consumed it (mode switch, project switch, profile change)", async () => {
    const tracker = createEndedSessionTracker();
    tracker.record("editor-session-4");
    await Promise.resolve();
    expect(tracker.consume("editor-session-4")).toBe(false);
  });

  it("a newer end is not cleared by the expiry of an earlier one", () => {
    const tasks: Array<() => void> = [];
    const tracker = createEndedSessionTracker(task => tasks.push(task));
    tracker.record("editor-session-5");
    tracker.record("editor-session-6");
    tasks[0]!();
    expect(tracker.consume("editor-session-6")).toBe(true);
    tasks[1]!();
    expect(tracker.consume("editor-session-6")).toBe(false);
  });
});
