import { browserReportCases, browserSmokeInventory, type BrowserCase } from "./browser-cases.mjs";
import { changeBrowserCommand } from "./browser-isolation";
import expectedSmoke from "../../config/gate/browser-smoke.json";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import gateMap from "../../config/gate/gate-map.json";
import performanceConfig from "../../config/gate/performance-lane.json";
import testTiers from "../../config/gate/test-tiers.json";
import playwrightConfig from "../../config/playwright.config";
import unitTestGroups from "../../config/unit-test-groups.json";
import { selectChangeGate, type TestTiers } from "./change-selection";
import { gateFullClassProblems } from "./gate-slow-list";
import { gateTestEnvironment } from "./gate-environment";
import { classifyPath, FAST_BROWSER_PROJECT, FAST_ISOLATED_PROJECTS, gateMapProblems, globToRegExp, selectGate, selectUnitSuites, type GateMap } from "./gate-tier";

const map = gateMap as GateMap;

describe("gate runners reject focused tests with CI unset", () => {
  it.each([
    { config: "playwright.config.ts", framework: "Playwright", playwright: true },
    { config: "playwright.gate.config.ts", framework: "Playwright", playwright: true },
    { config: "vitest.config.ts", framework: "Vitest", playwright: false },
    { config: "vitest.recovery.config.ts", framework: "Vitest", playwright: false },
    { config: "vitest-f19.config.ts", framework: "Vitest", playwright: false },
  ])("$framework rejects .only through $config", ({ config, playwright }) => {
    mkdirSync(".tmp", { recursive: true });
    const fixture = mkdtempSync(".tmp/focused-tests-");
    const file = playwright ? "probe.spec.ts" : "probe.test.ts";
    const runnerConfig = join(fixture, "config.ts");
    const fixtureConfig = playwright
      ? '{ ...config, testDir: import.meta.dirname, globalSetup: undefined, projects: undefined }'
      : '{ ...config, root: import.meta.dirname, plugins: [], test: { ...config.test, include: ["probe.test.ts"], projects: undefined, globalSetup: undefined, setupFiles: undefined } }';
    const environment: NodeJS.ProcessEnv = { ...process.env, ...gateTestEnvironment };
    delete environment.CI;
    try {
      writeFileSync(runnerConfig, `import config from "../../config/${config}"; export default ${fixtureConfig};\n`);
      writeFileSync(join(fixture, file),
        `import { test } from "${playwright ? "@playwright/test" : "vitest"}"; test.only("focused probe", () => {});\n`);
      const command = playwright
        ? ["node_modules/@playwright/test/cli.js", "test", "--list"]
        : ["node_modules/vitest/vitest.mjs", "run"];
      const result = spawnSync(process.execPath, [...command, "--config", runnerConfig],
        { env: environment, encoding: "utf8", timeout: 8000 });
      expect(result.error).toBeUndefined();
      expect(result.status, result.stdout + result.stderr).toBe(1);
      expect(result.stdout + result.stderr).toMatch(playwright ? /focused with '\.only' is not allowed/ : /Unexpected \.only modifier/);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  }, 10000);
});

describe("path-selected unit suites (#442)", () => {
  it.each([
    ["src/domain/calculators/index.ts", ["docs/README.md"], []],
    ["scripts/dev/gate-shards.py", ["src/features/shell/app-bar.tsx"], ["gate-tooling"]],
    ["scripts/release/install.sh", [], ["release-update"]],
    ["scripts/ops/cutover-scopesigma.sh", [], ["release-cutover"]],
    ["scripts/release/update.sh", [], ["release-update", "release-cutover"]],
    ["src/verification/release-cutover.test.ts", [], ["release-cutover"]],
    ["tests/serial-group-resources.ts", [], ["gate-tooling", "release-update", "release-cutover"]],
    ["tests/vitest-global-setup.ts", [], ["gate-tooling", "release-update", "release-cutover"]],
    ["src/verification/serial-group-protocol.ts", [], ["gate-tooling", "release-update", "release-cutover"]],
    ["src/config/verification-database-url.ts", [], ["gate-tooling", "release-update", "release-cutover"]],
  ] as const)("selects only the suites protecting %s", (path, otherPaths, expected) => {
    const suites = selectUnitSuites([path, ...otherPaths], map, unitTestGroups);
    expect(suites.filter(suite => suite.runs).map(suite => suite.name)).toEqual(expected);
  });

  it("runs every suite when no changed path proves a smaller selection", () => {
    const suites = selectUnitSuites([], map, unitTestGroups);
    expect(suites.every(suite => suite.runs && suite.reason === "no changed paths: a smaller selection cannot be proven")).toBe(true);
  });

  it.each([
    ["--full (also used by the nightly gate)", { forceFull: true }, "forced by --full"],
    ["a release tag", { releaseTag: "v0.4.1" }, "release tag v0.4.1"],
    ["a release-candidate tag", { releaseTag: "v0.4.1-rc.1" }, "release tag v0.4.1-rc.1"],
  ] as const)("selects all suites on %s", (_name, options, reason) => {
    const suites = selectUnitSuites(["src/features/shell/app-bar.tsx"], map, unitTestGroups, options);
    expect(suites.map(({ name, runs, reason }) => [name, runs, reason])).toEqual([
      ["gate-tooling", true, reason],
      ["release-update", true, reason],
      ["release-cutover", true, reason],
    ]);
  });
});

const SKIP = new Set([".git", "node_modules", ".next", ".pnpm-store", ".recovery-worker", ".server-hooks", ".stryker-tmp", "coverage", "playwright-report", "test-results", ".tmp", ".drizzle"]);

function repositoryFiles(root = process.cwd(), prefix = ""): string[] {
  const files: string[] = [];
  for (const name of readdirSync(join(root, prefix))) {
    // reports/private and reports/mutation hold generated evidence (Stryker writes HTML and scripts there), not source.
    if (SKIP.has(name) || (prefix === "reports/" && (name === "private" || name === "mutation"))) continue;
    const relative = `${prefix}${name}`;
    if (statSync(join(root, relative)).isDirectory()) files.push(...repositoryFiles(root, `${relative}/`));
    else files.push(relative);
  }
  return files;
}

describe("globToRegExp", () => {
  it.each([
    ["src/features/**", "src/features/shell/app-bar.tsx", true],
    ["src/features/**", "src/features-x/a.ts", false],
    ["tests/e2e/*.spec.ts", "tests/e2e/app-shell.spec.ts", true],
    ["tests/e2e/*.spec.ts", "tests/e2e/v0-acceptance/a.spec.ts", false],
    ["*.md", "README.md", true],
    ["*.md", "docs/a.md", false],
    ["compose*.yaml", "compose.isolated.yaml", true],
    ["src/**/*.test.ts", "src/a.test.ts", true],
    ["src/**/*.test.ts", "src/x/y/a.test.ts", true],
    ["a.b", "aXb", false],
  ])("%s matches %s: %s", (glob, path, expected) => {
    expect(globToRegExp(glob).test(path)).toBe(expected);
  });
});

describe("selectGate with the tracked map", () => {
  it("maps all keyboard/accessibility specs (including every axe partition) to every keyboard/focus UI rule (#142)", () => {
    const patterns = ["src/features/scope/**", "src/features/shell/**", "src/features/editing/**", "src/features/help/**"];
    const specs = [
      "tests/e2e/accessibility-recheck.spec.ts",
      "tests/e2e/grid-keyboard-cells.spec.ts",
      "tests/e2e/m7-accessibility.spec.ts",
      "tests/e2e/axe-smoke.spec.ts",
      "tests/e2e/axe-editors.spec.ts",
      "tests/e2e/axe-reports.spec.ts",
      "tests/e2e/axe-admin.spec.ts",
      "tests/e2e/axe-diagnosis.spec.ts",
    ];
    for (const pattern of patterns) {
      const rule = map.rules.find(rule => rule.pattern === pattern);
      expect(rule?.class, pattern).toBe("change");
      expect(rule?.specs, pattern).toEqual(expect.arrayContaining(specs));
    }
  });

  it("replays #123's changed paths with accessibility coverage after #139 (#142)", () => {
    // Exact `git diff --name-only 2eba68b7 dc7e82e8` paths, without this ticket's gate changes.
    const paths = [
      "docs/07_UI_UX_SPEC.md",
      "docs/DESIGN.md",
      "docs/DEVELOPMENT_HANDOFF.md",
      "docs/adr/ADR-075-workspace-shell-and-details-pane-redesign.md",
      "docs/design-system/components/Grid.md",
      "docs/planning/V0_KEYBOARD_AND_MODE.md",
      "logs/delivery/2026-11.md",
      "logs/deployments.jsonl",
      "src/app/styles/06b-grid.css",
      "src/features/help/keyboard-shortcuts.tsx",
      "src/features/scope/cell-value.tsx",
      "src/features/scope/daily-grid.tsx",
      "src/features/scope/loaded-workspace.tsx",
      "src/features/shell/use-region-cycle.ts",
      "tests/e2e/axe-smoke.spec.ts",
      "tests/e2e/grid-keyboard-cells.spec.ts",
      "tests/e2e/grid-restyle.spec.ts",
      "tests/e2e/scope-workspace.spec.ts",
      "tests/e2e/v0-shell-shortcuts.spec.ts",
    ];
    const selection = selectGate(paths, map);
    expect(selection.tier).toBe("change");
    expect(selection.browserSpecs).toEqual(expect.arrayContaining([
      "tests/e2e/accessibility-recheck.spec.ts",
      "tests/e2e/m7-accessibility.spec.ts",
      "tests/e2e/grid-keyboard-cells.spec.ts",
    ]));
    const dailyGridOnly = selectGate(["src/features/scope/daily-grid.tsx"], map);
    expect(dailyGridOnly.tier).toBe("change");
    expect(dailyGridOnly.browserSpecs).toContain("tests/e2e/accessibility-recheck.spec.ts");
  });

  it("selects the change gate for a UI-only diff, with the smoke set and the mapped specs", () => {
    const selection = selectGate(["src/features/shell/app-bar.tsx"], map);
    expect(selection.tier).toBe("change");
    expect(selection.browserSpecs).toEqual(expect.arrayContaining(map.smokeSpecs));
    expect(selection.browserSpecs).toContain("tests/e2e/compact-shell.spec.ts");
    expect(selection.decisions).toEqual([expect.objectContaining({ path: "src/features/shell/app-bar.tsx", class: "change" })]);
  });

  it.each([
    { path: "src/application/baseline-service.ts", spec: "tests/e2e/baseline-delta.spec.ts", recovery: false, files: [] },
    { path: "src/domain/calculators/index.ts", spec: "tests/e2e/pert-calculator.spec.ts", recovery: false, files: [] },
    { path: "src/db/schema/core.ts", spec: "tests/e2e/scope-workspace.spec.ts", recovery: true, files: [] },
    { path: "drizzle/0031_scope_item_completion_percent.sql", spec: "tests/e2e/project-import.spec.ts", recovery: true, files: [
      "src/application/admin-purge.integration.test.ts", "src/verification/release-migrations.integration.test.ts",
    ] },
  ])("uses the change tier and product triggers for $path", ({ path, spec, recovery, files }) => {
    const selection = selectGate([path], map);
    expect(selection.tier).toBe("change");
    const plan = selectChangeGate([path], map, {
      ...testTiers as TestTiers, performance: performanceConfig, base: "a".repeat(40), head: "b".repeat(40),
    }, unitTestGroups, () => new Set());
    expect([...plan.browser.specs, ...plan.browser.wholeSpecs]).toContain(spec);
    expect(plan.unit.recovery).toBe(recovery);
    expect(plan.unit.groups).toEqual(expect.arrayContaining(["integrity-audit", "integrity-audit-guards"]));
    expect(plan.unit.files).toEqual(expect.arrayContaining(files));
  });

  it("classifies import source files as product code", () => {
    expect(selectGate(["src/import/source-format.ts"], map).tier).toBe("change");
  });

  it("selects the full gate for gate infrastructure", () => {
    for (const path of [
      "Dockerfile", "compose.yaml", "package.json", "pnpm-lock.yaml", "next.config.ts", "config/gate/test-tiers.json",
      "config/vitest.config.ts", "config/playwright.config.ts", "config/stryker.config.mjs", "config/vitest.recovery.config.ts", "config/gate/gate-map.json", "config/gate/slow-unit-tests.json", "scripts/dev/verify.ts",
      "src/config/verification-database-url.ts", "src/config/verification-database-names.ts",
      "scripts/dev/run-unit-tests.ts", "scripts/dev/combine-gate-shards.ts", "src/verification/command-evidence.ts",
      "src/verification/gate-shards.ts", "scripts/dev/build-recovery-worker.ts", "scripts/dev/build-server-hooks.ts",
      "scripts/dev/check-standalone-trace.mjs", "scripts/dev/standalone-trace-policy.json", "scripts/ops/db-migrate-clean.ts",
      "scripts/gate.sh", "scripts/nightly-gate.sh", "scripts/dev/gate.mjs", "src/verification/gate-tier.ts", "tests/vitest-global-setup.ts", "tests/e2e/global-setup.ts", "tests/e2e/seed-data.ts",
    ]) {
      const selection = selectGate([path], map);
      expect(selection.tier, path).toBe("full");
      expect(selection.browserSpecs, path).toEqual([]);
    }
  });

  it.each([
    "src/app/projects/[projectId]/export/route.ts", "src/app/projects/[projectId]/baselines/report/route.tsx", "src/app/route.js",
    "src/app/projects/[projectId]/baselines/report/page.tsx", "src/app/page.tsx", "src/app/layout.tsx",
    "src/app/sign-in/page.tsx", "src/app/signed-out/page.tsx", "src/middleware.ts", "src/instrumentation.ts",
    "src/instrumentation-client.ts", "src/app/sitemap.ts", "src/app/robots.ts", "src/app/manifest.ts", "src/app/opengraph-image.tsx",
    "src/app/projects/twitter-image.tsx", "src/app/icon.tsx", "src/app/apple-icon.tsx",
  ])("selects the change gate for the server-side Next.js file %s", path => {
    expect(selectGate([path], map).tier).toBe("change");
  });

  it.each([
    ["src/app/projects/[projectId]/baselines/report/page.tsx", ["customer-delta-report", "baseline-delta"]],
    ["src/app/page.tsx", ["project-switcher"]],
    ["src/app/layout.tsx", ["entra-auth"]],
    ["src/features/bug-report/report-dialog.tsx", ["bug-report"]],
  ] as const)("selects related browser specs when %s changes", (path, specs) => {
    expect(selectGate([path], map).browserSpecs).toEqual(expect.arrayContaining(specs.map(spec => `tests/e2e/${spec}.spec.ts`)));
  });

  it.each(["src/app/icon.svg", "src/app/projects/[projectId]/baselines/report/report.css"])("keeps the client or static file %s on the change gate", path => {
    expect(selectGate([path], map).tier).toBe("change");
  });

  it.each(["newarea/thing.ts", "src/newarea/thing.ts", "unmapped-root-file.ts"])("selects the full gate for the unmapped path %s", path => {
    const selection = selectGate([path], map);
    expect(selection.tier).toBe("full");
    expect(selection.decisions[0]).toMatchObject({ class: "full", pattern: null });
    expect(selection.decisions[0]!.reason).toMatch(/unmapped/i);
  });

  it("selects the full gate for a mixed diff (UI plus gate configuration)", () => {
    const selection = selectGate(["src/features/shell/app-bar.tsx", "docs/README.md", "config/gate/test-tiers.json"], map);
    expect(selection.tier).toBe("full");
    expect(selection.decisions.map(row => row.class)).toEqual(["change", "none", "full"]);
  });

  it("keeps UI plus docs on the change gate", () => {
    expect(selectGate(["src/features/shell/app-bar.tsx", "docs/10_TESTING_AND_ACCEPTANCE.md"], map).tier).toBe("change");
  });

  it("always selects a changed browser spec", () => {
    const selection = selectGate(["tests/e2e/plan-view.spec.ts"], map);
    expect(selection.tier).toBe("change");
    expect(selection.browserSpecs).toContain("tests/e2e/plan-view.spec.ts");
    expect(selectGate(["src/features/shell/app-bar.tsx", "tests/e2e/about.spec.ts"], map).browserSpecs).toContain("tests/e2e/about.spec.ts");
  });

  it("selects the change gate for a changed spec in an isolated Playwright project", () => {
    expect(selectGate(["tests/e2e/project-setup.spec.ts"], map).tier).toBe("change");
  });

  it("requires a gate on every serial group's hash-bound fixtures", () => {
    const insufficient = Object.entries(unitTestGroups.serialGroups).flatMap(([name, group]) => {
      const paths = "fixtureRoots" in group ? Object.keys(group.fixtureRoots) : [];
      return paths
        .map(path => classifyPath(path, map))
        .filter(decision => decision.class === "none")
        .map(decision => `${name}: ${decision.path} is ${decision.class}`);
    });
    expect(insufficient).toEqual([]);
  });

  it("requires the change gate for a launch-checklist-only change and skips it for the pilot README", () => {
    expect(selectGate(["docs/operations/pilot/README.md"], map).tier).toBe("none");
    expect(selectGate(["docs/operations/pilot/launch-checklist.md"], map).tier).toBe("change");
  });

  it("needs no application gate for the private .github README, but not for the other .github files (#559)", () => {
    expect(selectGate([".github/README.md"], map).tier).toBe("none");
    expect(selectGate([".github/README.md", ".github/workflow-skills/example-skill/SKILL.md"], map).tier).toBe("full");
    expect(classifyPath(".github/workflow-skills/example-skill/SKILL.md", map).pattern).toBeNull();
  });

  it("needs no application gate for docs-only and rules-only diffs", () => {
    const selection = selectGate(["docs/adr/ADR-082-x.md", "AGENTS.md", "reports/delivery/2026-11-10/x.md", "docs/agents/way-of-working.html"], map);
    expect(selection.tier).toBe("none");
    expect(selection.browserSpecs).toEqual([]);
  });

  it("runs the change gate (lint and typecheck) for a docs script mixed with Markdown (#93)", () => {
    expect(selectGate(["docs/assets/readme/capture/capture.cjs", "docs/x/readme.md"], map).tier).toBe("change");
  });

  it("skips the application gate for a Claude settings-only change", () => {
    const path = ".claude/settings.json";
    expect(selectGate([path], map)).toMatchObject({
      tier: "none",
      browserSpecs: [],
      decisions: [{ path, class: "none", pattern: ".claude/**", reason: expect.stringMatching(/agent settings/) }],
    });
  });

  it.each(["docs/x/readme.md", "docs/x/run.sh"])("still needs no gate for the docs file %s", path => {
    expect(selectGate([path], map).tier).toBe("none");
  });

  it("keeps import and transfer templates under docs/ on the change gate", () => {
    expect(classifyPath("docs/templates/x.ts", map).class).toBe("change");
  });

  it.each(["LICENSE", "LICENSING.md", "CONTRIBUTING.md"])("needs no gate for the root licence file %s", path => {
    expect(selectGate([path], map).tier).toBe("none");
    expect(classifyPath(path, map).class).toBe("none");
  });

  it("selects the full gate when forced, and when there are no changed paths", () => {
    expect(selectGate(["src/features/shell/app-bar.tsx"], map, { forceFull: true })).toMatchObject({ tier: "full", forced: true, browserSpecs: [] });
    expect(selectGate([], map).tier).toBe("full");
    expect(selectGate([], map).reason).toMatch(/no changed paths/i);
  });

  it("returns sorted, unique browser specs and ignores blank or duplicated paths", () => {
    const selection = selectGate(["src/features/shell/app-bar.tsx", "src/features/shell/app-bar.tsx", "", "tests/e2e/app-shell.spec.ts"], map);
    expect(selection.decisions).toHaveLength(2);
    expect(selection.browserSpecs).toEqual([...new Set(selection.browserSpecs)].sort());
  });
});

describe("selectGate rule semantics", () => {
  const tiny: GateMap = {
    specPattern: "tests/e2e/*.spec.ts", smokeSpecs: ["tests/e2e/smoke.spec.ts"],
    rules: [
      { pattern: "ui/special/**", class: "full", reason: "special" },
      { pattern: "ui/**", class: "change", reason: "ui", specs: ["tests/e2e/ui.spec.ts"] },
      { pattern: "tests/e2e/*.spec.ts", class: "change", reason: "spec" },
      { pattern: "docs/**", class: "none", reason: "docs" },
    ],
  };

  it("applies the first matching rule", () => {
    expect(classifyPath("ui/special/a.ts", tiny)).toMatchObject({ class: "full", pattern: "ui/special/**" });
    expect(classifyPath("ui/a.ts", tiny)).toMatchObject({ class: "change", pattern: "ui/**" });
  });

  it("selects only smoke, mapped and changed specs", () => {
    expect(selectGate(["ui/a.ts", "tests/e2e/x.spec.ts"], tiny).browserSpecs).toEqual(["tests/e2e/smoke.spec.ts", "tests/e2e/ui.spec.ts", "tests/e2e/x.spec.ts"]);
  });
});

describe("the tracked gate map", () => {
  const files = repositoryFiles();
  let collected: BrowserCase[] | undefined;
  function listBrowserCases(config: string, filters: string[] = [], groups?: string) {
    const env: NodeJS.ProcessEnv = { ...process.env, ...gateTestEnvironment };
    if (groups === undefined) delete env.E2E_GROUPS;
    else env.E2E_GROUPS = groups;
    delete env.SCOPESIGMA_E2E_WORKERS;
    delete env.PLAYWRIGHT_JSON_OUTPUT_FILE;
    const listing = spawnSync(process.execPath, ["node_modules/@playwright/test/cli.js", "test",
      "--config", config, "--list", "--reporter=json", ...filters],
    { encoding: "utf8", env, maxBuffer: 16 * 1024 * 1024 });
    if (listing.status !== 0) throw new Error(listing.stderr || listing.stdout || String(listing.error));
    return browserReportCases(JSON.parse(listing.stdout));
  }
  const collectedBrowserCases = () => collected ??= listBrowserCases("config/playwright.config.ts");

  it("lists mapped core cases and attributes helper-defined tests to the selected whole spec", () => {
    const mapped = "tests/e2e/focus-return.spec.ts";
    const whole = "tests/e2e/axe-admin.spec.ts";
    const { argv, env } = changeBrowserCommand({ smokeTag: "@smoke", specs: [mapped], wholeSpecs: [whole], isolated: [] });
    const cases = listBrowserCases("config/playwright.gate.config.ts", argv.slice(2), env.E2E_GROUPS);
    expect(cases.some(row => row.file === mapped && row.tags.includes("@core") && !row.skipped)).toBe(true);
    expect(cases.some(row => row.file === whole && row.tags.length === 0 && !row.skipped)).toBe(true);
  });

  it.runIf(process.env.GATE_NIGHTLY_BUDGET_DRIFT === "1")("keeps the required smoke inventory equal to fresh Playwright collection", () => {
    expect(browserSmokeInventory(collectedBrowserCases())).toEqual(expectedSmoke);
  });

  it("is well formed and names only existing browser specs", () => {
    expect(gateMapProblems(map, new Set(files))).toEqual([]);
  });

  it.runIf(process.env.GATE_NIGHTLY_BUDGET_DRIFT === "1")("lists mapped specs that run whole because they have no smoke or core tag", () => {
    const mapped = new Set(map.rules.flatMap(rule => [...rule.specs ?? [], ...rule.isolatedSpecs?.map(entry => entry.spec) ?? []]));
    const tagged = new Set(collectedBrowserCases().filter(row => !row.skipped
      && row.tags.some(tag => tag === "@smoke" || tag === "@core")).map(row => row.file));
    const untagged = [...mapped].filter(file => (testTiers as TestTiers).browser[file]?.tier !== "nightly" && !tagged.has(file)).sort();
    expect(untagged).toMatchInlineSnapshot(`
      [
        "tests/e2e/about.spec.ts",
        "tests/e2e/app-bar-menus.spec.ts",
        "tests/e2e/axe-admin.spec.ts",
        "tests/e2e/axe-diagnosis.spec.ts",
        "tests/e2e/axe-editors.spec.ts",
        "tests/e2e/axe-reports.spec.ts",
        "tests/e2e/billing-packages.spec.ts",
        "tests/e2e/bug-report.spec.ts",
        "tests/e2e/compact-shell.spec.ts",
        "tests/e2e/d089-create-conflict.spec.ts",
        "tests/e2e/editing-estimate-conflict.spec.ts",
        "tests/e2e/field-help.spec.ts",
        "tests/e2e/jira-export.spec.ts",
        "tests/e2e/message-stack.spec.ts",
        "tests/e2e/msproject-export.spec.ts",
        "tests/e2e/pane-empty-project.spec.ts",
        "tests/e2e/plain-language.spec.ts",
        "tests/e2e/presentation-follow-ups.spec.ts",
        "tests/e2e/project-switcher.spec.ts",
        "tests/e2e/project-transfer-layout.spec.ts",
        "tests/e2e/staffing-overview.spec.ts",
        "tests/e2e/v0-shell-shortcuts.spec.ts",
      ]
    `);
  });

  it("keeps the gate entry points' dependency closure and test support in class full", () => {
    expect(map.schema).toBe(2);
    expect(gateFullClassProblems(map, new Set(files), file => readFileSync(file, "utf8"))).toEqual([]);
  });

  it("reports structural problems", () => {
    const broken = { specPattern: "tests/e2e/*.spec.ts", smokeSpecs: ["tests/e2e/missing.spec.ts"], rules: [
      { pattern: "**", class: "change", reason: "" }, { pattern: "x/**", class: "maybe", reason: "x" }, { pattern: "y/**", class: "full", reason: "y", specs: ["tests/e2e/app-shell.spec.ts"] },
    ] } as unknown as GateMap;
    expect(gateMapProblems(broken, new Set(files))).toEqual(expect.arrayContaining([
      expect.stringMatching(/missing\.spec\.ts/), expect.stringMatching(/reason/), expect.stringMatching(/top-level/), expect.stringMatching(/class/), expect.stringMatching(/specs.*full/),
    ]));
  });

  it("classifies every repository path; anything not explicitly change or none falls through to the full gate", () => {
    const decisions = files.map(file => classifyPath(file, map));
    expect(decisions.every(row => ["full", "change", "none"].includes(row.class))).toBe(true);
    expect(decisions.filter(row => row.pattern === null).every(row => row.class === "full")).toBe(true);
    // No change or none rule may begin with a wildcard segment: a new top-level area cannot silently opt into a smaller gate.
    for (const rule of map.rules.filter(rule => rule.class !== "full")) expect(rule.pattern.split("/")[0], rule.pattern).not.toMatch(/^\*\*?$/);
  });

  it("never classifies a file that lint or typecheck reaches as needing no gate (#93)", () => {
    // `eslint .` lints these extensions unless eslint.config.mjs ignores them, and tsconfig.json includes every .ts/.tsx file.
    const lintable = /\.(?:[cm]?[jt]s|[jt]sx)$/;
    const ungated = files.filter(file => lintable.test(file) && classifyPath(file, map).class === "none");
    expect(ungated).toEqual([]);
    // A docs-only diff skips the gate, so a new script anywhere under docs/ must select it. The records areas
    // (logs/, reports/, .impeccable/) hold no scripts; one added there fails the check above at the next gate run.
    for (const extension of ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"]) {
      for (const probe of [`docs/x.${extension}`, `docs/a/b/x.${extension}`]) expect(classifyPath(probe, map).class, probe).toBe("change");
    }
  });

  it("selects changed browser specs regardless of Playwright project", () => {
    const specs = files.filter(file => globToRegExp(map.specPattern).test(file));
    const independent = specs.filter(spec => playwrightProjectOf(spec) === FAST_BROWSER_PROJECT);
    const selectable = new Set([...map.smokeSpecs, ...map.rules.flatMap(rule => rule.specs ?? [])]);
    for (const spec of selectable) expect(playwrightProjectOf(spec), spec).not.toBeNull();
    for (const spec of specs) expect(classifyPath(spec, map).class, spec).toBe("change");
    expect(independent.length).toBeGreaterThan(30);
  });
});

function playwrightProjectOf(spec: string): string | null {
  // Every testMatch/testIgnore entry in the config is a "**/…" string glob.
  const matches = (patterns: unknown) => [patterns ?? []].flat().some(pattern => globToRegExp(String(pattern)).test(spec));
  const owners = (playwrightConfig.projects ?? []).filter(project => (project.testMatch === undefined || matches(project.testMatch)) && !matches(project.testIgnore));
  expect(owners.length, spec).toBeLessThanOrEqual(1);
  const owner = owners[0];
  if (!owner) return null;
  return owner.dependencies?.length ? `${owner.name} (dependent)` : owner.name ?? null;
}


describe("configured-calculator change coverage (#168)", () => {
  const isolated = { project: "chromium-configured-calculators", spec: "tests/e2e/configured-calculators.spec.ts" };

  it.each(["configured-calculator-editor.tsx", "configured-calculator-inputs.tsx"])("selects catalogue then isolated authoring coverage for %s", file => {
    const selection = selectGate([`src/features/calculators/${file}`], map);
    expect(selection.tier).toBe("change");
    expect(selection.browserSpecs).toContain("tests/e2e/calculator-catalogue.spec.ts");
    expect(selection.browserSpecs).not.toContain(isolated.spec);
    expect(selection.isolatedSpecs).toEqual([isolated]);
    expect(selection.decisions[0]?.reason).toContain("configured-calculators.spec.ts");
  });

  it("keeps generic calculator UI independent and a changed isolated spec on the change gate", () => {
    expect(selectGate(["src/features/calculators/calculators-screen.tsx"], map).isolatedSpecs).toEqual([]);
    expect(selectGate([isolated.spec], map)).toMatchObject({ tier: "change", isolatedSpecs: [] });
    expect(selectGate(["README.md"], map).isolatedSpecs).toEqual([]);
  });

  it("deduplicates and sorts isolated specs independently of chromium specs", () => {
    const entries = [isolated, { ...isolated, spec: "tests/e2e/a.spec.ts" }, isolated];
    const fixture: GateMap = { ...map, rules: [{ pattern: "ui/**", class: "change", reason: "fixture", isolatedSpecs: entries }] };
    expect(selectGate(["ui/a.ts", "ui/b.ts"], fixture).isolatedSpecs).toEqual([entries[1], isolated]);
  });

  it.each([
    { class: "full", isolatedSpecs: [isolated], problem: /isolatedSpecs.*change/ },
    { class: "none", isolatedSpecs: [isolated], problem: /isolatedSpecs.*change/ },
    { isolatedSpecs: [{ ...isolated, project: "chromium" }], problem: /project.*chromium/ },
    { isolatedSpecs: [{ ...isolated, project: "unknown" }], problem: /project.*unknown/ },
    { isolatedSpecs: [{ ...isolated, spec: "tests/e2e/missing.spec.ts" }], problem: /does not exist/ },
    { isolatedSpecs: [{ ...isolated, spec: "src/a.ts" }], problem: /not a browser spec/ },
    { specs: [isolated.spec], isolatedSpecs: [isolated], problem: /also.*specs/ },
  ])("rejects invalid isolated mapping: $problem", ({ problem, ...overrides }) => {
    const fixture = { ...map, smokeSpecs: [], rules: [{ pattern: "ui/**", class: "change", reason: "fixture", ...overrides }] } as GateMap;
    expect(gateMapProblems(fixture, new Set([isolated.spec]))).toEqual(expect.arrayContaining([expect.stringMatching(problem)]));
  });

  it("pins allowed isolated projects to the isolated Playwright projects and spec ownership", () => {
    for (const name of FAST_ISOLATED_PROJECTS) {
      expect(name).not.toBe(FAST_BROWSER_PROJECT);
      expect(playwrightConfig.projects?.find(project => project.name === name)?.dependencies ?? []).toEqual([]);
    }
    for (const rule of map.rules) for (const entry of rule.isolatedSpecs ?? []) {
      const project = playwrightConfig.projects?.find(project => project.name === entry.project);
      expect(project?.dependencies ?? []).toEqual([]);
      expect(playwrightProjectOf(entry.spec)).toBe(entry.project);
    }
  });
});
