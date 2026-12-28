import { describe, expect, it } from "vitest";
import { evaluateCommandEvidence, verificationCommands } from "./command-evidence";
import { gateStatus, testSteps } from "./gate-evidence";
import performanceConfig from "../../config/gate/performance-lane.json" with { type: "json" };
import { head, laneManifestFor } from "./command-evidence-fixture";

const laneManifest = laneManifestFor(performanceConfig.files);


function evidenceOptions({ performanceLane }: ReturnType<typeof laneManifest>) {
  return { gateRecord: { head, sourceRevision: head, performanceLane }, f19Files: performanceConfig.files };
}

describe("Recorded command evidence", () => {
  const manifest = laneManifest();
  it("requires the actual complete command set and source identity", () => {
    expect(evaluateCommandEvidence(null, manifest.sourceRevision, evidenceOptions(manifest))).toBe("NOT_RUN");
    expect(evaluateCommandEvidence(manifest, manifest.sourceRevision, evidenceOptions(manifest))).toBe("PASS");
    expect(evaluateCommandEvidence({ ...manifest, concurrency: undefined }, manifest.sourceRevision, evidenceOptions(manifest))).toBe("FAIL");
    expect(evaluateCommandEvidence(manifest, "b".repeat(40), evidenceOptions(manifest))).toBe("FAIL");
    expect(evaluateCommandEvidence({ ...manifest, commands: manifest.commands.map(row => ({ ...row, command: "pnpm lint" })) }, manifest.sourceRevision, evidenceOptions(manifest))).toBe("FAIL");
  });
  it("rejects change gate metadata even with a complete command manifest", () => {
    const options = evidenceOptions(manifest);
    expect(evaluateCommandEvidence(manifest, manifest.sourceRevision, {
      ...options, gateRecord: { ...options.gateRecord, tier: "change" },
    })).toBe("FAIL");
  });
  it.each(["UNRECORDED", "A".repeat(40)])("rejects %s even when it matches the expected revision", sourceRevision => {
    expect(evaluateCommandEvidence({ ...manifest, sourceRevision }, sourceRevision, evidenceOptions(manifest))).toBe("FAIL");
  });
  it("rejects missing outcomes, failures, and invented missing timestamps", () => {
    for (const change of [{ exitCode: 1 }, { status: "FAIL" }, { finishedAt: null }]) {
      const commands = [...manifest.commands]; commands[0] = { ...commands[0]!, ...change } as typeof commands[number];
      expect(evaluateCommandEvidence({ ...manifest, commands }, manifest.sourceRevision, evidenceOptions(manifest))).toBe("FAIL");
    }
  });
  it("preserves the evidence format shared with gate-status.sh", () => {
    expect(verificationCommands).toEqual([
      "pnpm lint", "pnpm typecheck", "pnpm test:budget", "pnpm test", "pnpm test:recovery", "pnpm build", "pnpm test:e2e:gate",
      "pnpm db:check", "pnpm db:migrate:clean", "pnpm audit --prod",
    ]);
    expect(gateStatus).toEqual({ PASS: "PASS", PASS_WITH_SKIPS: "PASS_WITH_SKIPS", FAIL: "FAIL", NOT_RUN: "NOT_RUN" });
    expect(testSteps).toEqual({ unit: { name: "unit-without-F19", lane: "unit" }, f19: { name: "f19-budgets", lane: "f19" } });
  });
  it("requires every command to have a recorded successful outcome", () => {
    const evaluate = (commands: typeof manifest.commands) => evaluateCommandEvidence({ ...manifest, commands }, manifest.sourceRevision, evidenceOptions(manifest));
    for (const command of verificationCommands) {
      expect(evaluate(manifest.commands.filter(row => row.command !== command)), `${command} missing`).toBe("FAIL");
      for (const status of ["FAIL", "NOT_RUN"]) {
        expect(evaluate(manifest.commands.map(row => row.command === command ? { ...row, status } : row)), `${command}: ${status}`).toBe("FAIL");
      }
    }
  });
});


it.each(["NOT_RUN", "FAIL"])("rejects a PASS aggregate hiding a %s required performance step", status => {
  const record = laneManifest();
  record.commands.find(row => row.command === "pnpm test")!.steps![1]!.status = status as "NOT_RUN" | "FAIL";
  expect(evaluateCommandEvidence(record, head, evidenceOptions(record))).toBe("FAIL");
});
it("rejects a planned skip when the matching gate decision requires F-19", () => {
  const record = laneManifest(true);
  record.performanceLane.runs = true;
  record.commands.find(row => row.command === "pnpm test")!.status = "PASS";
  expect(evaluateCommandEvidence(record, head, evidenceOptions(record))).toBe("FAIL");
});
it("accepts only a documented planned skip with complete unit evidence", () => {
  const record = laneManifest(true);
  const unit = record.commands.find(row => row.command === "pnpm test")!;
  expect(unit.status).toBe("PASS_WITH_SKIPS");
  expect(evaluateCommandEvidence(record, head, evidenceOptions(record))).toBe("PASS");
  for (const fault of ["reason", "failed", "unit", "steps", "missing-plan", "full-pass"] as const) {
    const copy = structuredClone(record);
    const candidate = copy.commands.find(row => row.command === "pnpm test")!;
    if (fault === "reason") Reflect.deleteProperty(candidate.steps![1]!, "reason");
    if (fault === "failed") candidate.steps![1]!.status = "FAIL";
    if (fault === "unit") candidate.steps![0]!.status = "NOT_RUN";
    if (fault === "steps") Reflect.deleteProperty(candidate, "steps");
    if (fault === "missing-plan") Reflect.deleteProperty(copy, "performanceLane");
    if (fault === "full-pass") candidate.status = "PASS";
    expect(evaluateCommandEvidence(copy, head, evidenceOptions(record)), fault).toBe("FAIL");
  }
});

it.each([
  ["missing gate record", null],
  ["mismatched gate head", { head: "b".repeat(40), sourceRevision: head }],
  ["mismatched gate source revision", { head, sourceRevision: "b".repeat(40) }],
] as const)("refuses an unsharded manifest with a planned F-19 skip and %s", (_, identity) => {
  const manifest = laneManifest(true);
  const gateRecord = identity && { ...identity, performanceLane: manifest.performanceLane };
  expect(evaluateCommandEvidence(manifest, head, { ...evidenceOptions(manifest), gateRecord })).toBe("FAIL");
});
