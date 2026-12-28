import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import config from "../../config/gate/performance-lane.json";
import { loadPerformanceLaneConfig } from "./performance-lane";

function withConfigFile(check: (file: string) => void) {
  const directory = mkdtempSync(join(tmpdir(), "performance-lane-"));
  try {
    check(join(directory, "performance-lane.json"));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

it("reports malformed performance configuration JSON", () => {
  withConfigFile(file => {
    writeFileSync(file, "{");
    expect(() => loadPerformanceLaneConfig(pathToFileURL(file))).toThrow(/performance-lane\.json.*invalid JSON/i);
  });
});

it("rejects invalid performance configuration after parsing JSON", () => {
  withConfigFile(file => {
    const configs = [
      ['{"triggers":[]}', /files/],
      ['{"files":["budget.test.ts"]}', /triggers/],
      ['{"files":[],"triggers":[]}', /files/],
      ['{"files":[1],"triggers":[]}', /files/],
      ['{"files":["budget.test.ts"],"triggers":[1]}', /triggers/],
    ] as const;
    for (const [content, message] of configs) {
      writeFileSync(file, content);
      expect(() => loadPerformanceLaneConfig(pathToFileURL(file)), content).toThrow(message);
    }
  });
});

it("loads the repository config from another working directory", () => {
  const startingDirectory = process.cwd();
  const directory = mkdtempSync(join(tmpdir(), "performance-lane-cwd-"));
  try {
    process.chdir(directory);
    expect(loadPerformanceLaneConfig()).toEqual(config);
  } finally {
    process.chdir(startingDirectory);
    rmSync(directory, { recursive: true, force: true });
  }
});

it("keeps the performance manifest behind the loader in verification source", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  // Tests may use the JSON as fixture data. The host status script uses Python
  // so it can verify evidence without a Node or pnpm installation.
  const allowed = new Set(["src/verification/performance-lane-config.mjs", "scripts/gate-status.sh"]);
  // Executable sources: the three tool trees, non-test helpers under tests/, and
  // repository-root build scripts (next.config.ts and similar run in release builds).
  const rootScripts = readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isFile()).map(entry => entry.name);
  const treeFiles = ["scripts", "src", "config", "tests"].flatMap(directory =>
    readdirSync(join(root, directory), { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile())
      .map(entry => relative(root, join(entry.parentPath, entry.name)).split(sep).join("/")));
  const offenders = [...rootScripts, ...treeFiles]
      .filter(file => /\.(?:[cm]?[jt]sx?|sh|py|ps1|bat|cmd)$/.test(file)
        && !/\.(?:test|spec)\.[^.]+$/.test(file)
        && !allowed.has(file)
        && readFileSync(join(root, file), "utf8").includes("performance-lane.json"));
  expect(offenders.sort()).toEqual([]);
});
