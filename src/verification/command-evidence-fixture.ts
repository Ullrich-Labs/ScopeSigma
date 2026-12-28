import { verificationCommands } from "./command-evidence";
import { gateConcurrency } from "./gate-concurrency";
import { commandLanes, testSteps } from "./gate-evidence";

/** Shared test fixtures for command-evidence verdicts (pure: no database, filesystem or config imports;
 * callers pass the F-19 file list so this module adds nothing to the release build-input closure). */
export const head = "a".repeat(40);

// A passing aggregate cannot conceal required or failed F-19 work.
export const laneManifestFor = (f19Files: readonly string[]) => function laneManifest(skipped = false) {
  const timestamp = "2026-09-30T12:00:00.000Z";
  const timing = { status: "PASS", exitCode: 0 as number | null, startedAt: timestamp as string | null, finishedAt: timestamp as string | null };
  const performanceLane = { runs: !skipped, reason: skipped ? "no trigger" : "required" };
  return { sourceRevision: head, concurrency: gateConcurrency(4), sourceDirty: "false", startedAt: timestamp, generatedAt: timestamp, performanceLane,
    commands: verificationCommands.map(command => ({ command, lane: commandLanes[command], ...timing,
      status: command === "pnpm test" && skipped ? "PASS_WITH_SKIPS" : "PASS",
      steps: command === "pnpm test" ? [
        { ...timing, name: "unit-without-F19", lane: "unit", reason: undefined as string | undefined },
        { ...timing, ...testSteps.f19, ...(skipped
          ? { status: "NOT_RUN", exitCode: null, startedAt: null, finishedAt: null, reason: performanceLane.reason }
          : { performance: { files: f19Files.map(file => ({ file, durationMs: 1 })) } }) },
      ] : undefined,
    })),
  };
};
