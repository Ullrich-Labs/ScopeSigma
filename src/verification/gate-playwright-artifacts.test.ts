import { mkdir, mkdtemp, readFile, readdir, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { runWithPlaywrightArtifacts } from "../../scripts/dev/gate-playwright-artifacts";
import { browserCommands, laneIds } from "./gate-evidence";
import { gateConcurrency } from "./gate-concurrency";
import { createGateRun, runGateLanes } from "./gate-lanes";

vi.mock(import("node:fs/promises"), async importOriginal => {
  const fs = await importOriginal();
  return { ...fs, rm: vi.fn(fs.rm) };
});

it.each([0, 1])("exports only bounded Playwright failure artifacts after exit %i", async exitCode => {
  await mkdir(".tmp", { recursive: true });
  const staging = await mkdtemp(".tmp/gate-artifacts-test-");
  try {
    const evidence = join(staging, "lanes");
    await mkdir(evidence);
    await writeFile(join(evidence, "e2e.log"), "browser output");
    await writeFile(join(staging, "outside"), "outside test-results");
    const result = await runWithPlaywrightArtifacts(staging, async outputDir => {
      const failure = join(outputDir, "01-failed-test");
      await mkdir(failure, { recursive: true });
      await writeFile(join(failure, "error-context.md"), "context");
      await writeFile(join(failure, "test-failed-1.png"), "screenshot");
      await writeFile(join(failure, "trace.zip"), "trace");
      await writeFile(join(failure, ".env"), "do not copy");
      await writeFile(join(outputDir, "trace.zip"), "outside a per-test folder");
      await writeFile(join(outputDir, "..", "test-failed-1.png"), "outside test-results");
      await symlink(join(process.cwd(), staging, "outside"), join(failure, "test-failed-2.png"));

      const oversized = join(outputDir, "02-large-trace");
      await mkdir(oversized);
      await writeFile(join(oversized, "trace.zip"), "");
      // This trace would fit by itself. Earlier artifacts push the total over 25 MiB.
      await truncate(join(oversized, "trace.zip"), 25 * 1024 * 1024);
      for (let i = 0; i < 100; i++) {
        const folder = join(outputDir, `03-failed-${String(i).padStart(2, "0")}`);
        await mkdir(folder);
        await writeFile(join(folder, "error-context.md"), "small");
      }
      return exitCode;
    });
    expect(result).toBe(exitCode);
    expect(await readFile(join(evidence, "e2e.log"), "utf8")).toBe("browser output");
    const paths = (await readdir(evidence, { recursive: true, withFileTypes: true }))
      .filter(entry => !entry.isDirectory())
      .map(entry => relative(evidence, join(entry.parentPath, entry.name))).sort();
    const failure = join("e2e-artifacts", "01-failed-test");
    const exported = [
      ...["error-context.md", "test-failed-1.png", "trace.zip"].map(name => join(failure, name)),
      ...Array.from({ length: 97 }, (_, i) =>
        join("e2e-artifacts", `03-failed-${String(i).padStart(2, "0")}`, "error-context.md")),
    ];
    expect(paths).toEqual(exitCode === 0 ? ["e2e.log"] : [...exported, "e2e.log"]);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
});

it.each([
  { browserCode: 0, gateCode: 0, status: "PASS" },
  { browserCode: 7, gateCode: 1, status: "FAIL" },
])("reports browser exit $browserCode even if scratch cleanup fails", async ({ browserCode, gateCode, status }) => {
  const now = () => "2026-11-27T00:00:00.000Z";
  const record = createGateRun({ sourceRevision: "test", sourceDirty: "false", f19Files: [], now });
  record.concurrency = gateConcurrency(6);
  const cleanupError = new Error("scratch cleanup failed");
  using diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
  let scratch: string | undefined;
  try {
    const exitCode = await runGateLanes(record, { now, run: async (_lane, argv) => {
      if (argv.join(" ") !== browserCommands.test) return 0;
      return runWithPlaywrightArtifacts(".", async outputDir => {
        scratch = dirname(outputDir);
        vi.mocked(rm).mockRejectedValueOnce(cleanupError);
        return browserCode;
      });
    } }, [laneIds.e2e]);

    expect(exitCode).toBe(gateCode);
    expect(record.commands.find(row => row.command === browserCommands.test))
      .toMatchObject({ status, exitCode: browserCode });
    expect(diagnostic).toHaveBeenCalledWith(expect.stringContaining("clean"), cleanupError);
  } finally {
    if (scratch) await rm(scratch, { recursive: true, force: true });
  }
});

it.each([
  { link: "export", externalFile: "lanes/e2e-artifacts/failed/error-context.md" },
  { link: "export/lanes", externalFile: "e2e-artifacts/failed/error-context.md" },
  { link: "export/lanes/e2e-artifacts", externalFile: "failed/error-context.md" },
  { link: "export/lanes/e2e-artifacts/failed", externalFile: "error-context.md" },
  { link: "export/lanes/e2e-artifacts/failed/error-context.md", externalFile: "" },
])("refuses the destination symlink at $link", async ({ link, externalFile }) => {
  await mkdir(".tmp", { recursive: true });
  const staging = await mkdtemp(".tmp/gate-artifacts-links-");
  using diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const linkPath = join(staging, link);
    const outside = resolve(staging, "outside");
    const sentinel = join(outside, externalFile);
    await mkdir(dirname(sentinel), { recursive: true });
    await writeFile(sentinel, "keep this");
    await mkdir(dirname(linkPath), { recursive: true });
    await symlink(outside, linkPath);

    const result = await runWithPlaywrightArtifacts(join(staging, "export"), async outputDir => {
      const failure = join(outputDir, "failed");
      await mkdir(failure, { recursive: true });
      await writeFile(join(failure, "error-context.md"), "browser failure");
      return 7;
    });

    expect(result).toBe(7);
    expect(await readFile(sentinel, "utf8")).toBe("keep this");
    expect(diagnostic).toHaveBeenCalledWith(expect.stringContaining("Could not export"), expect.any(Error));
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
});
