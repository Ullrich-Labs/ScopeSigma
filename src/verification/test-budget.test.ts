import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const script = fileURLToPath(new URL("../../scripts/dev/check-test-budget.mjs", import.meta.url));

function check(report: unknown, budget: number, baseline: object, source = "", sourceFile = "example.test.ts") {
  const root = mkdtempSync(join(tmpdir(), "test-budget-"));
  try {
    writeFileSync(join(root, "baseline.json"), JSON.stringify(baseline));
    writeFileSync(join(root, "report.json"), JSON.stringify(report));
    writeFileSync(join(root, "package.json"), JSON.stringify({ version: "3.2.1" }));
    mkdirSync(dirname(join(root, sourceFile)), { recursive: true });
    writeFileSync(join(root, sourceFile), source);
    const args = Array.isArray(report) ? [String(budget), "report.json", "baseline.json"] : ["--timings", "report.json", "baseline.json"];
    const result = spawnSync(process.execPath, [script, ...args], {
      cwd: root, encoding: "utf8",
    });
    const timings = join(root, "reports/private/test-timings.json");
    return { ...result, timings: existsSync(timings) ? JSON.parse(readFileSync(timings, "utf8")) : undefined };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function collected(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    file: "example.test.ts", name: `example ${index}`, location: { line: 1, column: 1 },
  }));
}

const assertion = (title: string, duration: number) => ({ title, fullName: `suite ${title}`, duration });
const reportFor = (...assertionResults: ReturnType<typeof assertion>[]) =>
  ({ testResults: [{ name: "example.test.ts", assertionResults }] });

it.each([
  { reason: "SIGKILL", source: 'process.kill(process.pid, "SIGKILL");', status: 137 },
  { reason: "exit 137", source: "process.exitCode = 137;", status: 137 },
  { reason: "collection failure", source: "process.exitCode = 1;", status: 1 },
])("returns $status from inventory after $reason", ({ source, status }) => {
  const root = mkdtempSync(join(tmpdir(), "test-budget-"));
  try {
    mkdirSync(join(root, "config/gate"), { recursive: true });
    writeFileSync(join(root, "config/gate/test-budget.json"), JSON.stringify({ cases: 1 }));
    mkdirSync(join(root, "node_modules/vitest"), { recursive: true });
    writeFileSync(join(root, "node_modules/vitest/vitest.mjs"), source);
    const result = spawnSync(process.execPath, [script, "--changed-files", "example.test.ts"], {
      cwd: root, encoding: "utf8",
    });
    expect(result.status).toBe(status);
    expect(result.stderr.trim()).toBe("Test budget: Vitest could not collect its test cases.");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("reports the case count without any advisory, whatever the baseline or ticket budget", () => {
  for (const [count, budget] of [[12, 10], [2, 10], [26, 25], [1, 10]] as const) {
    const result = check(collected(count), budget, { cases: 1 });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain(`Test cases: ${count}.`);
  }
});

it("records every measured test and flags only large deviations from its baseline", () => {
  const report = reportFor(assertion("near baseline", 4500), assertion("past margin", 6001));
  const baseline = { defaultCaseDurationMs: 2000, byFile: { "example.test.ts": [
    { pattern: "past margin", baselineDurationMs: 3000, reason: "Recorded peak for the fixture." },
  ] } };
  const result = check(report, 10, baseline);
  expect(result.status).toBe(0);
  expect(result.stderr).not.toContain("near baseline");
  expect(result.stderr).toContain("past margin");
  expect(result.timings.cases).toEqual([
    { file: "example.test.ts", name: "suite near baseline", durationMs: 4500, baselineMs: 2000, warningAtMs: 5000, flagged: false },
    { file: "example.test.ts", name: "suite past margin", durationMs: 6001, baselineMs: 3000, warningAtMs: 6000, flagged: true },
  ]);
});

it("warns for text-only repository assertions outside pure calculation code", () => {
  const source = `import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
const content = readFileSync("package.json", "utf8");
const read = (file: string) => readFileSync(new URL(\`./\${file}\`, import.meta.url), "utf8");
function readAsync(file: string) {
  return readFile(file, "utf8");
}
function manifest(path = "package.json") {
  return readFileSync(path, "utf8");
}
it("records the package version", () => {
  expect(content).toContain("version");
});
it("reads through an arrow helper", () => {
  expect(read("package.json")).toContain("version");
});
it("reads through an async helper", async () => {
  expect(await readAsync("package.json")).toMatch(/version/);
});
it("reads through an omitted helper argument", () => {
  expect(manifest()).toContain("version");
});
it("overrides a helper default with a temporary path", () => {
  expect(manifest("../runtime-fixture.json")).toMatch(/fixture/);
});
it("preserves a documented setting", () => {
  // Safety contract: the package manifest always includes a version.
  expect(content).toMatch(/version/);
});
it("checks a parsed manifest", () => {
  expect(content).toContain("version");
  expect(JSON.parse(content).version).toBe(packageVersion);
});
it("reads a temporary fixture", () => {
  expect(read("../runtime-fixture.json")).toMatch(/fixture/);
});`;
  const report = source.split("\n").flatMap((line, index) => {
    const name = /^it\("([^"]+)"/.exec(line)?.[1];
    return name ? [{ file: "example.test.ts", name, location: { line: index + 1, column: 1 } }] : [];
  });
  const weakNames = ["records the package version", "reads through an arrow helper", "reads through an async helper",
    "reads through an omitted helper argument"];
  const baseline = { cases: report.length };
  const result = check(report, 10, baseline, source);
  expect(result.stderr.trim().split("\n")).toEqual(weakNames.map(name =>
    expect.stringContaining(`Test budget advisory: example.test.ts: ${name}: name the Safety contract`)));
  expect(result.status).toBe(0);
  expect(check(report, 10, {
    ...baseline, weakFileReads: { "example.test.ts": weakNames },
  }, source).status).toBe(0);
});

it("still requires a named safety contract for text-only assertions in pure calculation tests", () => {
  const file = "src/domain/calculators/example.test.ts";
  const report = [{ ...collected(1)[0]!, file, location: { line: 2, column: 1 } }];
  const source = `import { readFileSync } from "node:fs";
it("checks a calculation fixture", () => {
  expect(readFileSync("package.json", "utf8")).toContain("version");
});`;
  const result = check(report, 10, { cases: 1 }, source, file);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(`${file}: example 0: name the Safety contract`);
});

it("rejects a package version literal on the expected side of an assertion", () => {
  const report = collected(1);
  const source = `it("checks version metadata", () => {
  expect(actual).toEqual({ version: "3.2.1" });
  expect("3.2.1").toBe(packageVersion);
});`;
  const result = check(report, 10, { cases: 1 }, source);
  expect(result.stderr.trim()).toMatch(/^Test budget: example\.test\.ts:2: expected literal 3\.2\.1[^\n]+$/);
  expect(result.status).toBe(1);
  expect(check(report, 10, { cases: 1 }, source.replace('"3.2.1"', "packageVersion")).status).toBe(0);
  const tableSource = `const rows = [{ version: "3.2.1" }] as const;
it.each(rows)("checks row metadata", ({ version }) => {
  expect(actual).toBe(version);
});
it.each([
  ["3.2.1"],
])("checks inline row metadata", (version) => {
  expect(actual).toBe(version);
});`;
  const tableReport = [2, 7].map(line => ({ ...report[0], location: { line, column: 1 } }));
  const tableResult = check(tableReport, 10, { cases: 2 }, tableSource);
  expect(tableResult.stderr).toContain("example.test.ts:1: expected literal 3.2.1");
  expect(tableResult.stderr).toContain("example.test.ts:6: expected literal 3.2.1");
  expect(tableResult.status).toBe(1);
  expect(check(tableReport, 10, { cases: 2 }, tableSource.replaceAll('"3.2.1"', '"3.2.0"')).status).toBe(0);

  const taggedSource = `it.each\`
  input       | expected
  \${"3.2.0"}  | \${"3.2.1"}
  \${"3.2.1"}  | \${false}
\`("checks tagged rows", ({ input, expected: result }) => {
  expect(parse(input)).toBe(result);
});`;
  const taggedReport = Array.from({ length: 2 }, () => ({ ...report[0], location: { line: 6, column: 2 } }));
  const taggedResult = check(taggedReport, 10, { cases: 2 }, taggedSource);
  expect(taggedResult.stderr.trim()).toBe("Test budget: example.test.ts:3: expected literal 3.2.1 repeats package.json version.");
  expect(taggedResult.status).toBe(1);
  expect(check(taggedReport, 10, { cases: 2 }, taggedSource.replace('| ${"3.2.1"}', '| ${false}')).status).toBe(0);

  const inputSource = `it.each([
  ["3.2.1", false],
])("checks version input %s", (input, expected) => {
  expect(parse(input)).toBe(expected);
});`;
  const inputReport = [{ ...report[0], location: { line: 3, column: 1 } }];
  const inputResult = check(inputReport, 10, { cases: 1 }, inputSource);
  expect(inputResult.stderr).toBe("");
  expect(inputResult.status).toBe(0);
});
