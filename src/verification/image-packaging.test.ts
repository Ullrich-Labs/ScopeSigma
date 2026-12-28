import { spawnSync } from "node:child_process";
import { globSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { assertNoImageLibraries } from "../../scripts/dev/standalone-image-libraries.mjs";
import tracePolicy from "../../scripts/dev/standalone-trace-policy.json";
import { assertProductionImports, productionPackageDirectories, releaseToolKeep } from "../../scripts/release/package-tools-policy.mjs";
import { globToRegExp } from "./gate-classification.mjs";

const roots: string[] = [];
function temporaryRoot() {
  const root = mkdtempSync(join(tmpdir(), "image-packaging-"));
  roots.push(root);
  return root;
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe("release configuration", () => {
  const deployScripts = globSync("scripts/ops/deploy/*.sh").sort();

  function expectRuntimeBindAddress(dockerfile: string) {
    const runtime = dockerfile.replace(/^[\t ]*#[^\r\n]*\r?\n/gm, "").replace(/\\[\t ]*\r?\n/g, "")
      .split(/(?=^[\t ]*FROM[\t ]+)/im)
      .find(stage => /^[\t ]*FROM[^\r\n]*[\t ]AS[\t ]+runtime[\t ]*$/im.test(stage));
    let hostname: string | undefined;
    for (const [, env = ""] of runtime?.matchAll(/^[\t ]*ENV[\t ]+([^\r\n]+)/gim) ?? []) {
      const legacyHostname = env.match(/^HOSTNAME[\t ]+(.*)$/);
      if (legacyHostname) {
        hostname = legacyHostname[1]?.trim();
        continue;
      }

      // Keep quoted or escaped whitespace inside its assignment.
      const assignments = env.match(/(?:\\.|"(?:\\.|[^"\\])*"|'[^']*'|[^\s"'\\])+/g) ?? [];
      if (!assignments[0]?.includes("=")) continue;
      for (const assignment of assignments) {
        const equals = assignment.indexOf("=");
        if (equals === -1) continue;
        const name = assignment.slice(0, equals).replace(/^(["'])(.*)\1$/, "$2");
        if (name === "HOSTNAME") {
          hostname = assignment.slice(equals + 1).replace(/^(["'])(.*)\1$/, "$2");
        }
      }
    }
    expect(hostname, "runtime stage HOSTNAME").toBe("0.0.0.0");
  }

  it.each([
    "compose.yaml",
    "compose.pilot.yaml",
    "scripts/release/compose.yaml",
  ])("keeps browser test settings out of %s", file => {
    const config = readFileSync(file, "utf8");
    expect(config).not.toContain("PLAYWRIGHT_TEST");
    expect(config).not.toContain("SCOPESIGMA_E2E_");
  });

  it("keeps browser test settings out of the Dockerfile and deployment configuration", () => {
    expect(deployScripts.length).toBeGreaterThan(0);
    for (const file of [
      "Dockerfile",
      ".env.example",
      "scripts/ops/deploy/site.example.env",
      "scripts/deploy.sh",
      "scripts/deploy.ps1",
      "scripts/release/install.sh",
      "scripts/release/update.sh",
      "scripts/release/env-defaults.json",
      ...deployScripts,
    ]) {
      const config = readFileSync(file, "utf8");
      expect(config, file).not.toContain("PLAYWRIGHT_TEST");
      expect(config, file).not.toContain("SCOPESIGMA_E2E_");
    }
  });

  it("binds the Dockerfile runtime stage to all interfaces", () => {
    expectRuntimeBindAddress(readFileSync("Dockerfile", "utf8"));
  });

  it.each([
    "ENV HOSTNAME=127.0.0.1",
    'ENV OTHER="some value" HOSTNAME="127.0.0.1" PORT=3000',
    "ENV HOSTNAME=0.0.0.0 HOSTNAME=127.0.0.1",
    ["ENV OTHER=value \\", "    # runtime binding", "    HOSTNAME=127.0.0.1"].join("\n"),
  ])("rejects a later runtime binding in %s", override => {
    const dockerfile = [
      "FROM scratch AS runtime",
      "ENV HOSTNAME=0.0.0.0",
      override,
    ].join("\n");
    expect(() => expectRuntimeBindAddress(dockerfile)).toThrow(/runtime stage HOSTNAME/);
  });

  it.each([
    "compose.yaml",
    "compose.pilot.yaml",
    "compose.local.yaml",
    "compose.isolated.yaml",
    "scripts/release/compose.yaml",
  ])("keeps hostname overrides and env_file out of %s", file => {
    const config = readFileSync(file, "utf8").replace(/^[\t ]*#.*$/gm, "");
    expect(config).not.toMatch(/\bHOSTNAME\b/);
    expect(config).not.toMatch(/\benv_file\b/);
  });
});

describe("standalone image libraries", () => {
  it("accepts a clean directory", () => {
    expect(() => assertNoImageLibraries(temporaryRoot())).not.toThrow();
  });
  it.each([
    "node_modules/sharp/index.js", "node_modules/@img/sharp-linux-x64/package.json",
    "node_modules/.pnpm/sharp@0.35.5/node_modules/sharp/package.json",
    "node_modules/.pnpm/@img+sharp-libvips-linux-x64@1.0.0/lib/libvips.so",
    "lib/libvips-cpp.so.42",
  ])("rejects a planted copy at %s", path => {
    const root = temporaryRoot();
    const target = join(root, path);
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, "fake");
    expect(() => assertNoImageLibraries(root)).toThrow(/Forbidden image librar/);
  });
  it("rejects a sharp symlink without following it", () => {
    const root = temporaryRoot();
    symlinkSync("/missing", join(root, "sharp"));
    expect(() => assertNoImageLibraries(root)).toThrow(/sharp/);
  });
});

describe("release tool policy", () => {
  it("retains application licence files", () => {
    expect(releaseToolKeep.has("LICENSE")).toBe(true);
    expect(releaseToolKeep.has("LICENSING.md")).toBe(true);
    expect(releaseToolKeep.has("THIRD_PARTY_NOTICES.md")).toBe(true);
  });
  it("accepts dependencies, subpaths and Node builtins", () => {
    const imports = ["pg", "@example/runtime/subpath", "node:fs", "fs/promises"].map(path => ({ path, external: true }));
    expect(() => assertProductionImports({ outputs: { "tool.js": { imports } } }, { pg: "1", "@example/runtime": "1" })).not.toThrow();
  });
  it("rejects a dev-only external import", () => {
    expect(() => assertProductionImports({ outputs: { "tool.js": { imports: [{ path: "tsx/esm", external: true }] } } }, { pg: "1" })).toThrow(/tsx/);
  });
  it("checks every output and ignores bundled imports", () => {
    expect(() => assertProductionImports({ outputs: {
      "one.js": { imports: [{ path: "internal.js", external: false }] },
      "two.js": { imports: [{ path: "dotenv", external: true }] },
    } }, {})).toThrow(/dotenv/);
  });
});

it("collects nested and optional production packages without the project root", () => {
  expect([...productionPackageDirectories([{ path: "/app", dependencies: {
    pg: { path: "/app/node_modules/.pnpm/pg@1/node_modules/pg", dependencies: {
      shared: { path: "/app/node_modules/.pnpm/shared@1/node_modules/shared" },
    }, optionalDependencies: {
      optional: { path: "/app/node_modules/.pnpm/optional@1/node_modules/optional" },
    } },
  } }])]).toEqual(["pg@1", "shared@1", "optional@1"]);
});

describe("standalone project files", () => {
  const script = fileURLToPath(new URL("../../scripts/dev/check-standalone-trace.mjs", import.meta.url));
  const fullFiles = [...tracePolicy.files, ...tracePolicy.fullContextOnly];

  function checkTrace(files: string[], context = "full", recordedDirectory?: string) {
    const root = temporaryRoot();
    if (recordedDirectory) mkdirSync(join(root, ".next", "standalone", recordedDirectory), { recursive: true });
    for (const file of files) {
      const target = join(root, ".next", "standalone", file);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, file === ".recovery-worker/sources.json" ? JSON.stringify({ files: recordedDirectory ? [recordedDirectory] : [] }) : "");
    }
    return spawnSync(process.execPath, [script], {
      cwd: root, encoding: "utf8", env: { ...process.env, STANDALONE_BUILD_CONTEXT: context },
    });
  }

  it("accepts all previously shipped project files and skips the generated and dependency directories", () => {
    const result = checkTrace([...fullFiles, ".next/generated.js", "node_modules/example/index.js"]);
    expect(result.status, result.stderr).toBe(0);
  });

  it("accepts the reduced release-bundle file list", () => {
    const result = checkTrace(tracePolicy.files, "bundle");
    expect(result.status, result.stderr).toBe(0);
  });

  it("excludes test tooling and build outputs from tracing while retaining checked-in reports", () => {
    expect(tracePolicy.tracingExcludes).toEqual(expect.arrayContaining([
      "./config/gate/browser-smoke.json",
      "./reports/private/**/*",
      "./reports/mutation/**/*",
      "./test-results/**/*",
      "./playwright-report/**/*",
      "./blob-report/**/*",
      "./coverage/**/*",
      "./out/**/*",
      "./.tmp/**/*",
      "./.drizzle/**/*",
      "./.pnpm-store/**/*",
      "./.stryker-tmp/**/*",
    ]));
    expect(tracePolicy.tracingExcludes).not.toContain("./reports/**/*");
  });

  it("excludes generated gate lane reports while retaining checked-in milestone evidence", () => {
    const excludes = tracePolicy.tracingExcludes.map(globToRegExp);
    const isExcluded = (file: string) => excludes.some(pattern => pattern.test(`./${file}`));
    for (const file of [
      "reports/m7/lanes/recovery-vitest.json",
      "reports/m7/lanes/unit-timings.json",
      "reports/m4a/lanes/retry/f19-vitest.json",
    ]) {
      expect(isExcluded(file), file).toBe(true);
    }
    expect(isExcluded("reports/m3/user-acceptance.json")).toBe(false);
  });

  const testMigration = "drizzle/9999_update_test_only.sql";

  it("accepts the test migration in the test bundle", () => {
    const result = checkTrace([...tracePolicy.files, testMigration], "test-migration-bundle");
    expect(result.status, result.stderr).toBe(0);
  });

  it.each(["full", "bundle"])("rejects the test migration in the %s context", context => {
    const files = context === "full" ? fullFiles : tracePolicy.files;
    const result = checkTrace([...files, testMigration], context);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain(`Unexpectedly traced: ${testMigration}`);
  });

  it("rejects a second migration in the test bundle", () => {
    const extra = "drizzle/9998_other.sql";
    const result = checkTrace([...tracePolicy.files, testMigration, extra], "test-migration-bundle");
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain(`Unexpectedly traced: ${extra}`);
  });

  it("rejects an unknown build context", () => {
    const result = checkTrace(tracePolicy.files, "unknown");
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain("Unknown standalone build context: unknown");
  });

  it("rejects an empty directory at a recorded recovery-source path", () => {
    const source = "src/domain/decimal.ts";
    const result = checkTrace(fullFiles, "full", source);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain(`Unexpectedly traced: ${source}`);
  });

  it("rejects an empty config/public-snapshot directory (F-14 expects it absent)", () => {
    const root = temporaryRoot();
    const standalone = join(root, ".next", "standalone");
    for (const file of fullFiles) {
      const target = join(standalone, file);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, file === ".recovery-worker/sources.json" ? JSON.stringify({ files: [] }) : "");
    }
    mkdirSync(join(standalone, "config", "public-snapshot"), { recursive: true });
    const result = spawnSync(process.execPath, [script], {
      cwd: root, encoding: "utf8", env: { ...process.env, STANDALONE_BUILD_CONTEXT: "full" },
    });
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain("Unexpectedly traced: config/public-snapshot");
  });

  it("rejects a full-context build that drops a previously shipped file", () => {
    const removed = "config/gate/gate-map.json";
    const result = checkTrace(fullFiles.filter(file => file !== removed));
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain(`Missing: ${removed}`);
  });

  it("reports every unexpected project file in a single trace check", () => {
    const unexpectedFiles = [
      "config/gate/performance-lane.json",
      "config/gate/shards.json",
      "config/gate/nested/gate-map.json",
      "config/github/ruleset-main-rules.json",
      "config/github/ruleset-protection-probe.json",
      "config/github/nested/future.json",
      "config/unit-test-durations.json",
      "config/unit-test-future.json",
      "src/verification/gate-evidence.json",
      "src/new-runtime-leak.js",
    ];
    const result = checkTrace([...fullFiles, ...unexpectedFiles]);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain(`Unexpectedly traced: ${unexpectedFiles.sort().join(", ")}.`);
  });
});
