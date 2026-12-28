import { z } from "zod";
import { tourSteps, type TourAdvance } from "./tour-steps";

export { tourStorageKey } from "./storage-key";
// Version 2 (D-137): the mode-menu and Settings-menu steps changed the step order; earlier records are not resumed.
// Version 3 (D-137 slice 8): the Change Set chooser steps (change-set-pick, change-set-use) changed the step list again.
// Version 4 (D-143): the two mode-menu steps become the single mode-toggle step.
const runSchema = z.object({ version: z.literal(4), projectId: z.string().uuid(), code: z.string().regex(/^TOUR-\d{8}-\d{6}(?:-[a-f0-9]{8})?$/),
  startedAt: z.string().datetime(), endedAt: z.string().datetime().nullable(), phase: z.enum(["running", "paused", "finished", "exited"]),
  index: z.number().int().min(0).max(tourSteps.length - 1), stepStartedAt: z.number().nonnegative().nullable(),
  viewport: z.object({ width: z.number().positive(), height: z.number().positive() }),
  steps: z.array(z.object({ id: z.string(), status: z.enum(["pending", "completed", "skipped"]), ms: z.number().nonnegative() })).length(tourSteps.length),
});
export type TourRun = z.infer<typeof runSchema>;
export type TourEvent = { type: "next" | "action" | "skip" | "back" | "pause" | "resume" | "exit" };
export function startTour(project: { projectId: string; code: string }, now: number, viewport: TourRun["viewport"]): TourRun {
  return { version: 4, ...project, startedAt: new Date(now).toISOString(), endedAt: null, phase: "running", index: 0, stepStartedAt: now, viewport,
    steps: tourSteps.map(step => ({ id: step.id, status: "pending", ms: 0 })) };
}
export function transitionTour(run: TourRun, event: TourEvent, now: number): TourRun {
  if (run.phase === "finished" || run.phase === "exited") return run;
  if (event.type === "resume") return run.phase === "paused" ? { ...run, phase: "running", stepStartedAt: now } : run;
  if (event.type !== "exit" && run.phase !== "running") return run;
  if (event.type === "back" && run.index === 0) return run;
  if (event.type === "next" && tourSteps[run.index]!.advance !== "next") return run;
  if (event.type === "action" && tourSteps[run.index]!.advance === "next") return run;
  const steps = run.steps.map((step, index) => index === run.index ? { ...step,
    ms: step.ms + (run.stepStartedAt === null ? 0 : Math.max(0, now - run.stepStartedAt)),
    status: event.type === "skip" ? "skipped" as const : ["next", "action"].includes(event.type) ? "completed" as const : step.status } : step);
  if (event.type === "pause") return { ...run, steps, phase: "paused", stepStartedAt: null };
  if (event.type === "exit") return { ...run, steps, phase: "exited", endedAt: new Date(now).toISOString(), stepStartedAt: null };
  if (event.type === "back") return { ...run, steps, index: run.index - 1, stepStartedAt: now };
  if (run.index === tourSteps.length - 1) return { ...run, steps, phase: "finished", endedAt: new Date(now).toISOString(), stepStartedAt: null };
  return { ...run, steps, index: run.index + 1, stepStartedAt: now };
}
export function restoreTour(value: string | null): TourRun | null {
  try {
    const result = runSchema.safeParse(JSON.parse(value ?? "null"));
    if (!result.success || result.data.steps.some((step, index) => step.id !== tourSteps[index]!.id)) return null;
    return result.data;
  } catch { return null; }
}
export function serializeTour(run: TourRun): string { return JSON.stringify(run); }
export function tourRecord(run: TourRun) {
  return { kind: "GUIDED_TOUR_USER_RUN", tourVersion: run.version, practiceProject: { id: run.projectId, code: run.code }, startedAt: run.startedAt, endedAt: run.endedAt,
    outcome: run.phase, durationMs: Math.max(0, Date.parse(run.endedAt ?? run.startedAt) - Date.parse(run.startedAt)),
    steps: run.steps.map(step => ({ ...step, useCase: tourSteps.find(definition => definition.id === step.id)!.useCase })), viewport: run.viewport };
}

/** Reopen a safe UI checkpoint after reload/project return; never replay a save. */
export function recoverTour(run: TourRun, now: number): TourRun {
  if (run.phase === "finished" || run.phase === "exited") return run;
  const indexOf = (id: string) => tourSteps.findIndex(step => step.id === id);
  const checkpoint = run.index <= indexOf("search") ? run.index
    : run.index <= indexOf("close-history") ? indexOf("inspect")
      : run.index <= indexOf("save-estimate") ? indexOf("edit-mode")
        : run.index <= indexOf("save-staffing") ? indexOf("staffing-edit")
          : run.index <= indexOf("close-resources") ? indexOf("staffing-inspect")
            : run.index <= indexOf("baseline-create") ? indexOf("baselines")
              : run.index <= indexOf("close-contributions") ? indexOf("baseline-a") : indexOf("backup-settings");
  const steps = run.steps.map((step, index) => index === run.index ? { ...step,
    ms: step.ms + (run.stepStartedAt === null ? 0 : Math.max(0, now - run.stepStartedAt)) } : step);
  return { ...run, steps, index: checkpoint, phase: "running", stepStartedAt: now };
}

/** A completed save may remove its control before observation reaches this step. */
export function tourActionComplete(advance: TourAdvance, observed: boolean, satisfied: boolean, allowCompleted = true): boolean {
  if (advance === "next") return false;
  return satisfied && (observed || (allowCompleted && advance.action === "click" && !!advance.until && advance.acceptCompleted === true));
}
