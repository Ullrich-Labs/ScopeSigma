import { describe, expect, it } from "vitest";
import { placeTourCard, tourClearArea } from "./tour-dom";
import { recoverTour, restoreTour, serializeTour, startTour, tourRecord, transitionTour, tourActionComplete } from "./tour-state";
import { tourSteps } from "./tour-steps";

const project = { projectId: "019cefc2-2280-7000-8000-000000000001", code: "TOUR-20261014-180000" };
const start = () => startTour(project, 1000, { width: 1280, height: 720 });
describe("guided tour state", () => {
  it("allows Next only for explanation and action completion only for action steps", () => {
    const initial = start();
    expect(transitionTour(initial, { type: "action" }, 1200)).toBe(initial);
    const next = transitionTour(initial, { type: "next" }, 1500);
    expect(next.index).toBe(1); expect(next.steps[0]).toMatchObject({ status: "completed", ms: 500 });
    expect(transitionTour(next, { type: "next" }, 2000)).toBe(next);
    expect(transitionTour(next, { type: "action" }, 2000).steps[1]).toMatchObject({ status: "completed", ms: 500 });
  });
  it("records skips, revisits with Back, and accumulates time without negative durations", () => {
    const skipped = transitionTour(start(), { type: "skip" }, 1500);
    expect(skipped.steps[0]).toMatchObject({ status: "skipped", ms: 500 });
    const back = transitionTour(skipped, { type: "back" }, 1800);
    expect(back.index).toBe(0); expect(back.steps[1]!.ms).toBe(300);
    expect(transitionTour(back, { type: "back" }, 2000)).toBe(back);
    expect(transitionTour(back, { type: "next" }, 1700).steps[0]).toMatchObject({ status: "completed", ms: 500 });
  });
  it("pauses action/skip/back events and excludes paused time from step timings", () => {
    const paused = transitionTour(start(), { type: "pause" }, 1500);
    for (const type of ["action", "next", "skip", "back", "pause"] as const) expect(transitionTour(paused, { type }, 9000)).toBe(paused);
    const resumed = transitionTour(paused, { type: "resume" }, 10000);
    const next = transitionTour(resumed, { type: "next" }, 10500);
    expect(next.steps[0]!.ms).toBe(1000); expect(next.phase).toBe("running");
  });
  it("round trips persistence and rejects malformed, stale, or foreign step schemas", () => {
    const run = transitionTour(start(), { type: "next" }, 1200);
    expect(restoreTour(serializeTour(run))).toEqual(run);
    expect(restoreTour(null)).toBeNull(); expect(restoreTour("{")).toBeNull();
    expect(restoreTour(JSON.stringify({ ...run, index: 999 }))).toBeNull();
    expect(restoreTour(JSON.stringify({ ...run, code: "REAL-PROJECT" }))).toBeNull();
    expect(restoreTour(JSON.stringify({ ...run, steps: run.steps.map(step => ({ ...step, id: "old-version" })) }))).toBeNull();
    // D-137 changed the step order (mode and Settings menu steps, then the slice 8 Change Set chooser steps);
    // D-143 merges the mode steps; versions 1–3 are not resumed.
    expect(run.version).toBe(4);
    expect(restoreTour(JSON.stringify({ ...run, version: 1 }))).toBeNull();
    expect(restoreTour(JSON.stringify({ ...run, version: 2 }))).toBeNull();
    expect(restoreTour(JSON.stringify({ ...run, version: 3 }))).toBeNull();
  });
  it("uses the split mode toggle and reaches backup through Settings (D-143)", () => {
    const ids = tourSteps.map(step => step.id);
    expect(ids).not.toContain("edit-mode-menu");
    expect(tourSteps.find(step => step.id === "edit-mode")!.target).toMatchObject({ by: "role", role: "button", name: "Viewing: switch to Editing", displayName: "Viewing" });
    expect(tourSteps.find(step => step.id === "staffing-edit")!.target).toMatchObject({ name: "Viewing: switch to Editing" });
    expect(ids.indexOf("backup-settings")).toBe(ids.indexOf("backup-open") - 1);
    expect(tourSteps.find(step => step.id === "backup-settings")!.target).toEqual({ by: "role", role: "button", name: "Settings" });
    for (const step of tourSteps) expect(step.body, step.id).not.toMatch(/View\/Edit switch|yellow Editing chip|in the header/);
  });
  it("recovers dialogs at safe checkpoints while retaining all prior statuses and timings", () => {
    let run = start();
    const indexOf = (id: string) => tourSteps.findIndex(step => step.id === id);
    for (const [current, expected] of [["edit-mode", "edit-mode"], ["change-set-use", "edit-mode"], ["hours", "edit-mode"], ["save-staffing", "staffing-edit"], ["resources-read", "staffing-inspect"], ["baseline-name", "baselines"], ["contributions-read", "baseline-a"], ["backup-open", "backup-settings"], ["backup-close", "backup-settings"]]) {
      run = { ...run, index: indexOf(current!), phase: "paused", stepStartedAt: null };
      const restored = recoverTour(run, 3000);
      expect(restored.index).toBe(indexOf(expected!)); expect(restored.steps).toEqual(run.steps);
      expect(restored.phase).toBe("running"); expect(restored.stepStartedAt).toBe(3000);
    }
    const exited = transitionTour(start(), { type: "exit" }, 2000);
    expect(recoverTour(exited, 3000)).toBe(exited);
  });
  it("finishes with a complete user evidence record and exits honestly with pending steps", () => {
    let run = start();
    for (let index = 0; index < tourSteps.length; index++) run = transitionTour(run, { type: index === 2 ? "skip" : tourSteps[index]!.advance === "next" ? "next" : "action" }, 2000 + index * 100);
    expect(run.phase).toBe("finished"); expect(run.steps.filter(step => step.status === "skipped")).toHaveLength(1);
    expect(transitionTour(run, { type: "back" }, 99999)).toBe(run);
    const record = tourRecord(run);
    expect(record).toMatchObject({ kind: "GUIDED_TOUR_USER_RUN", tourVersion: 4, practiceProject: { id: project.projectId, code: project.code }, outcome: "finished", viewport: { width: 1280, height: 720 } });
    expect(record.endedAt).not.toBeNull(); expect(record.durationMs).toBeGreaterThan(0);
    const exited = transitionTour(start(), { type: "exit" }, 1800);
    expect(tourRecord(exited)).toMatchObject({ outcome: "exited", durationMs: 800 });
    expect(exited.steps.every(step => step.status === "pending")).toBe(true);
    expect(transitionTour(exited, { type: "resume" }, 5000)).toBe(exited);
  });
});

describe("shared step module and overlay placement", () => {
  it("has unique stable IDs, all five use cases in order, and real targets/actions", () => {
    expect(new Set(tourSteps.map(step => step.id)).size).toBe(tourSteps.length);
    expect([...new Set(tourSteps.map(step => step.useCase))]).toEqual([1, 2, 3, 4, 5]);
    for (const step of tourSteps) {
      expect(step.title.length).toBeGreaterThan(0); expect(step.body.length).toBeGreaterThan(0);
      expect(step.target.name.length).toBeGreaterThan(0);
      if (step.advance !== "next" && step.advance.action === "fill") expect(step.body).toContain(step.advance.value);
    }
    expect(tourSteps.find(step => step.id === "backup-capture")!.advance).not.toBe("next");
  });
  it("positions beside targets without overlap at both required viewports", () => {
    for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) {
      for (const target of [{ x: 24, y: 20, width: 600, height: 35 }, { x: 160, y: 340, width: 960, height: 32 }, { x: 1130, y: 630, width: 110, height: 35 }]) {
        const card = placeTourCard(target, { width: 310, height: 280 }, viewport)!;
        expect(card).not.toBeNull(); expect(card.x).toBeGreaterThanOrEqual(0); expect(card.y).toBeGreaterThanOrEqual(0);
        expect(card.x + card.width).toBeLessThanOrEqual(viewport.width); expect(card.y + card.height).toBeLessThanOrEqual(viewport.height);
        expect(card.x >= target.x + target.width || card.x + card.width <= target.x || card.y >= target.y + target.height || card.y + card.height <= target.y).toBe(true);
      }
    }
    expect(placeTourCard({ x: 0, y: 0, width: 1280, height: 720 }, { width: 310, height: 280 }, { width: 1280, height: 720 })).toBeNull();
  });
  it("keeps an open app-bar menu clear of the card as well as the target (D-137)", () => {
    const trigger = { x: 1060, y: 19, width: 105, height: 34 }, menu = { x: 895, y: 59, width: 270, height: 150 };
    const area = tourClearArea(trigger, [menu, { x: 0, y: 0, width: 0, height: 0 }]);
    expect(area).toEqual({ x: 895, y: 19, width: 270, height: 190 });
    const card = placeTourCard(area, { width: 310, height: 280 }, { width: 1280, height: 720 })!;
    expect(card.y >= menu.y + menu.height || card.x + card.width <= menu.x).toBe(true);
    expect(tourClearArea(trigger, [])).toEqual(trigger);
  });
});

describe("completed tour actions", () => {
  it("accepts an already-saved estimate even without observing the button click", () => {
    const index = tourSteps.findIndex(step => step.id === "save-estimate");
    const step = tourSteps[index]!;
    expect(tourActionComplete(step.advance, false, true)).toBe(true);
    expect(tourActionComplete(step.advance, false, false)).toBe(false);
    expect(tourActionComplete(step.advance, false, true, false)).toBe(false);
    expect(tourActionComplete(step.advance, true, true, false)).toBe(true);
    expect(transitionTour({ ...start(), index }, { type: "action" }, 2000).index).toBe(index + 1);
  });
  it("requires observed actions on ordinary steps and never completes Next implicitly", () => {
    expect(tourActionComplete({ action: "click", until: { target: { by: "label", name: "Baseline A" }, state: "visible" } }, false, true)).toBe(false);
    expect(tourActionComplete({ action: "click" }, true, true)).toBe(true);
    expect(tourActionComplete({ action: "fill", value: "48" }, true, false)).toBe(false);
    expect(tourActionComplete("next", true, true)).toBe(false);
  });
  it("uses read-only regions for every Next step", () => {
    for (const step of tourSteps.filter(step => step.advance === "next")) expect(step.target.by, step.id).toBe("tour");
  });
});
