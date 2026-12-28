import { expect, it, vi } from "vitest";
import { evaluateCommandEvidence } from "./command-evidence";
import { head, laneManifestFor } from "./command-evidence-fixture";
import performanceConfig from "../../config/gate/performance-lane.json" with { type: "json" };

const laneManifest = laneManifestFor(performanceConfig.files);

// Imports the M3 report script, whose closure reaches database test support, so this
// file stays in the serial group (unit-test-groups guard).
it.each([
  ["missing", null, "FAIL"],
  ["stale", "b".repeat(40), "FAIL"],
  ["matching", head, "PASS"],
] as const)("reports %s gate evidence in the M3 acceptance summary", async (_, gateHead, expected) => {
  const manifest = laneManifest(true);
  const writeFile = vi.fn<(filename: string, content: string) => Promise<void>>();
  const evaluate = vi.fn(evaluateCommandEvidence);
  vi.doMock("./command-evidence", async importOriginal => ({
    ...await importOriginal<typeof import("./command-evidence")>(),
    evaluateCommandEvidence: evaluate,
  }));
  vi.stubEnv("SOURCE_REVISION", head);
  const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  vi.doMock("node:fs/promises", () => ({
    mkdir: vi.fn(),
    writeFile,
    readFile: async (filename: string) => {
      if (filename.endsWith("/verification-run.json")) return JSON.stringify(manifest);
      if (filename.endsWith("/gate-run.json") && gateHead) {
        return JSON.stringify({ head: gateHead, sourceRevision: gateHead, performanceLane: manifest.performanceLane });
      }
      throw Object.assign(new Error(filename), { code: "ENOENT" });
    },
  }));
  try {
    await import("../../scripts/dev/m3-generate-reports");
    if (gateHead === null) {
      expect(evaluate.mock.calls[0]?.[2].gateRecord).toBeNull();
    }
    const summary = writeFile.mock.calls.find(([filename]) => filename.endsWith("/m3-acceptance-summary.json"));
    expect(summary).toBeDefined();
    expect(JSON.parse(summary![1]).automatedChecks).toBe(expected);
  } finally {
    vi.doUnmock("./command-evidence");
    vi.doUnmock("node:fs/promises");
    vi.resetModules();
    vi.unstubAllEnvs();
    stdout.mockRestore();
  }
});
