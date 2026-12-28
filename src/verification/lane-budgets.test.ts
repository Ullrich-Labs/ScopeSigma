import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { planRepositoryChangeGate, resolveMappedBrowserSpecs, type TestTiers } from "./change-selection";
import type { GateMap } from "./gate-tier";
import groups from "../../config/unit-test-groups.json";
import performance from "../../config/gate/performance-lane.json";
import smoke from "../../config/gate/browser-smoke.json";
import { describe, expect, it } from "vitest";
import { browserReportCases } from "./browser-cases.mjs";
import { changeBrowserDiscoveryCommand } from "./browser-isolation";
import { createChangeLaneRun } from "./gate-lanes";
import {
  evaluateLaneBudgets,
  laneBudgetAction,
  laneReferenceFingerprint,
  laneSelections,
  parseLaneBudgets,
  type LaneBudgetsConfig,
} from "./lane-budgets";

const fixtureLane = { files: 0, fingerprint: "0".repeat(64) };
const fixtureSelection = { static: fixtureLane, unit: { ...fixtureLane, groups: [] }, build: fixtureLane, browser: fixtureLane };

const scopeFixtureSelection = { ...fixtureSelection, browser: { files: 5, fingerprint: "1".repeat(64) } };
const workers = { browser: 6, serial: 2, database: 2, pure: 3, schedule: "concurrent", unitSchedule: "overlap" } as const;
const plainFixtureReference = {
  scenario: "plain-product",
  path: "about-service.ts",
  lanes: {
    static: { seconds: 10, budgetSeconds: 30 },
    unit: { seconds: 75, budgetSeconds: 75 },
    build: { seconds: 12, budgetSeconds: 30 },
    browser: { seconds: 40, budgetSeconds: 50 },
  },
  total: 87,
  selection: fixtureSelection,
  workers,
};

const baseConfig: LaneBudgetsConfig = {
  schema: 2,
  tier: "change",
  totalBudgetSeconds: 120,
  growthWarning: { ratio: 1.2, minExtraSeconds: 5 },
  recorded: {
    "fixture-host": {
      [laneReferenceFingerprint(fixtureSelection, workers)]: plainFixtureReference,
      [laneReferenceFingerprint(scopeFixtureSelection, workers)]: {
        ...plainFixtureReference,
        scenario: "scope",
        path: "workspace-screen.tsx",
        lanes: { ...plainFixtureReference.lanes, unit: { seconds: 98, budgetSeconds: 120 } },
        selection: scopeFixtureSelection,
        total: 104,
      },
    },
  },
};

// These paths drive the plan. Their files are not test dependencies.
const canonicalPaths = {
  "plain-product": ["src/application", "about-service.ts"].join("/"),
  scope: ["src/features/scope", "workspace-screen.tsx"].join("/"),
  editing: ["src/features/editing", "editing-workbench.tsx"].join("/"),
};
const referenceHost = "mac-gate-host";
const readConfig = () => parseLaneBudgets(JSON.parse(readFileSync("config/gate/lane-budgets.json", "utf8")));
const playwrightListingTimeoutMs = 60_000;

function repositorySelection(path: string, resolveBrowser = false) {
  const map = JSON.parse(readFileSync("config/gate/gate-map.json", "utf8")) as GateMap;
  const tiers = JSON.parse(readFileSync("config/gate/test-tiers.json", "utf8")) as TestTiers;
  const { plan, inventory } = planRepositoryChangeGate([path], map, {
    ...tiers, base: "a".repeat(40), head: "b".repeat(40), performance,
  }, groups);
  if (resolveBrowser && plan.browser.specs.length) {
    const { argv: [command, ...args], env } = changeBrowserDiscoveryCommand(plan.browser);
    const report = execFileSync(command!, ["--silent", ...args], {
      encoding: "utf8", env: { ...process.env, ...env, PLAYWRIGHT_JSON_OUTPUT_FILE: undefined },
      timeout: playwrightListingTimeoutMs, maxBuffer: 8 * 1024 * 1024,
    });
    resolveMappedBrowserSpecs(plan, browserReportCases(JSON.parse(report)));
  }
  const smokeSpecs = smoke.tests.map(id => id.split(" › ")[1]!);
  return { plan, selection: laneSelections(plan, inventory, groups, performance.files, smokeSpecs, []) };
}

describe("evaluateLaneBudgets", () => {
  it.each([
    {
      name: "below budget and below growth thresholds",
      host: "fixture-host",
      lane: "unit",
      seconds: 70,
      budgetSeconds: 75,
      recordedSeconds: 75,
      overBudget: 0,
      growthWarning: false,
      expectedWarning: null,
    },
    {
      name: "exactly at lane budget and below growth thresholds",
      host: "fixture-host",
      lane: "unit",
      seconds: 75,
      budgetSeconds: 75,
      recordedSeconds: 75,
      overBudget: 0,
      growthWarning: false,
      expectedWarning: null,
    },
    {
      name: "above lane budget without triggering growth warning",
      host: "fixture-host",
      lane: "unit",
      seconds: 80,
      budgetSeconds: 75,
      recordedSeconds: 75,
      overBudget: 5,
      growthWarning: false,
      expectedWarning: "lane unit: 80 s, 5 s over the 75 s budget",
    },
    {
      name: "above 20 % ratio but below +5 s extra",
      host: "fixture-host",
      lane: "static",
      seconds: 14,
      budgetSeconds: 30,
      recordedSeconds: 10,
      overBudget: 0,
      growthWarning: false,
      expectedWarning: null,
    },
    {
      name: "above 20 % ratio and exactly at +5 s extra",
      host: "fixture-host",
      lane: "static",
      seconds: 15,
      budgetSeconds: 30,
      recordedSeconds: 10,
      overBudget: 0,
      growthWarning: false,
      expectedWarning: null,
    },
    {
      name: "below 20 % ratio and above +5 s extra",
      host: "fixture-host",
      lane: "unit",
      seconds: 85,
      budgetSeconds: 75,
      recordedSeconds: 75,
      overBudget: 10,
      growthWarning: false,
      expectedWarning: "lane unit: 85 s, 10 s over the 75 s budget",
    },
    {
      name: "exactly at 20 % ratio and above +5 s extra",
      host: "fixture-host",
      lane: "unit",
      seconds: 90,
      budgetSeconds: 75,
      recordedSeconds: 75,
      overBudget: 15,
      growthWarning: false,
      expectedWarning: "lane unit: 90 s, 15 s over the 75 s budget",
    },
    {
      name: "above 20 % ratio and above +5 s extra while within budget",
      host: "fixture-host",
      lane: "browser",
      seconds: 49,
      budgetSeconds: 50,
      recordedSeconds: 40,
      overBudget: 0,
      growthWarning: true,
      expectedWarning: "lane browser: 49 s, 23 % over the recorded 40 s",
    },
    {
      name: "above 20 % ratio, above +5 s extra and over budget emits one combined line",
      host: "fixture-host",
      lane: "unit",
      seconds: 91,
      budgetSeconds: 75,
      recordedSeconds: 75,
      overBudget: 16,
      growthWarning: true,
      expectedWarning: "lane unit: 91 s, 21 % over the recorded 75 s, 16 s over the 75 s budget",
    },
  ] as const)("$name", ({
    host,
    lane,
    seconds,
    budgetSeconds,
    recordedSeconds,
    overBudget,
    growthWarning,
    expectedWarning,
  }) => {
    const result = evaluateLaneBudgets([{ lane, seconds, tests: 10, files: 2 }], host, baseConfig, {
      totalSeconds: 50, selection: fixtureSelection, workers,
    });
    expect(result.lanes[0]).toMatchObject({
      lane,
      seconds,
      tests: 10,
      files: 2,
      budgetSeconds,
      recordedSeconds,
      overBudget,
      growthWarning,
    });
    const laneWarnings = result.warnings.filter(line => line.startsWith("lane "));
    expect(laneWarnings).toEqual(expectedWarning ? [expectedWarning] : []);
  });

  it("compares a Scope unit time to its own measurement when the unit selection also matches plain product", () => {
    // Keep the historical 97.9 s case independent of timing refreshes. The
    // repository-config cases below verify the current references and selections.
    const result = evaluateLaneBudgets([{ lane: "unit", seconds: 97.9 }], "fixture-host", baseConfig, {
      selection: scopeFixtureSelection, totalSeconds: 103.7, workers, action: "required",
    });
    expect(result.lanes[0]).toMatchObject({ recordedSeconds: 98, budgetSeconds: 120 });
    expect(result.warnings).toEqual([]);
    expect(result.total.action).toBeUndefined();
  });

  it.each(Object.entries(canonicalPaths))("compares every lane for the recorded %s selection", (scenario, path) => {
    const config = readConfig();
    const { plan } = repositorySelection(path);
    const reference = Object.values(config.recorded[referenceHost]!).find(entry => entry.scenario === scenario)!;
    const lanes = createChangeLaneRun({} as never).lanes.map(({ lane }) => ({ lane, seconds: reference.lanes[lane].seconds }));
    const result = evaluateLaneBudgets(lanes, referenceHost, config, {
      selection: reference.selection, totalSeconds: 125, workers: reference.workers, action: laneBudgetAction([path], plan, config),
    });
    expect(result.lanes.map(row => row.comparisonSkipped)).toEqual(lanes.map(() => undefined));
    for (const row of result.lanes) {
      expect(row).toMatchObject({
        budgetSeconds: reference.lanes[row.lane].budgetSeconds,
        recordedSeconds: reference.lanes[row.lane].seconds,
      });
    }
    expect(result.total).toMatchObject({ seconds: 125, budgetSeconds: 120, recordedSeconds: reference.total, action: "required" });
    expect(result.warnings).toEqual(["total: 125 s, 5 s over the 120 s budget"]);
  }, playwrightListingTimeoutMs + 10_000);

  it.each([
    ["src/db", "client.ts", "database or migration exception"],
    ["drizzle", "0000_m0_scaffold.sql", "database or migration exception"],
    ["src/application", "project-export-service.ts", "required"],
    ["scripts/ops/deploy", "deploy.sh", undefined],
  ])("uses the total only for an unrecorded selection at %s/%s", (area, file, action) => {
    const path = `${area}/${file}`;
    const config = readConfig();
    const { plan, selection } = repositorySelection(path);
    const reference = Object.values(config.recorded[referenceHost]!).find(entry => entry.scenario === "plain-product")!;
    const lanes = createChangeLaneRun({} as never).lanes.map(({ lane }) => ({ lane, seconds: 125 }));
    const result = evaluateLaneBudgets(lanes, referenceHost, config, {
      selection, totalSeconds: 125, workers: reference.workers, action: laneBudgetAction([path], plan, config),
    });
    for (const row of result.lanes) {
      expect(row).toMatchObject({ budgetSeconds: null, recordedSeconds: null, comparisonSkipped: expect.any(String) });
    }
    expect(result.warnings).toEqual(["total: 125 s, 5 s over the 120 s budget"]);
    expect(result.total.action).toBe(action);
  });

  it("reports the absolute total only when there is no reference for the host role", () => {
    const result = evaluateLaneBudgets([{ lane: "build", seconds: 125 }], "unknown-host-role", baseConfig, {
      totalSeconds: 125, selection: fixtureSelection, workers, action: "required",
    });
    expect(result.warnings).toEqual(["total: 125 s, 5 s over the 120 s budget"]);
    expect(result.total).toMatchObject({ recordedSeconds: null, growthWarning: false });
    expect(result.total.action).toBeUndefined();
  });

  it("reports the same plain-product file delta regardless of reference order", () => {
    const alternateWorkers = { ...workers, browser: 3 };
    const alternateSelection = { ...fixtureSelection, browser: { files: 3, fingerprint: "2".repeat(64) } };
    const references = [
      [laneReferenceFingerprint(fixtureSelection, workers), plainFixtureReference],
      [laneReferenceFingerprint(alternateSelection, alternateWorkers), {
        ...plainFixtureReference, selection: alternateSelection, workers: alternateWorkers,
      }],
    ] as const;
    for (const entries of [references, [...references].reverse()]) {
      const config = { ...baseConfig, recorded: { "fixture-host": Object.fromEntries(entries) } };
      const result = evaluateLaneBudgets([{ lane: "browser", seconds: 40 }], "fixture-host", config, {
        selection: scopeFixtureSelection, totalSeconds: 87, workers,
      });
      expect(result.lanes[0]?.comparisonSkipped).toBe("selection has no reference (+2 files against plain product)");
    }
  });

  it("evaluates elapsed verification time independently of the lane durations", () => {
    const result = evaluateLaneBudgets(
      [
        { lane: "static", seconds: 10 },
        { lane: "unit", seconds: 60 },
        { lane: "build", seconds: 30 },
        { lane: "browser", seconds: 50 },
      ],
      "fixture-host",
      baseConfig,
      { totalSeconds: 125, action: "required", selection: fixtureSelection, workers },
    );
    expect(result.total).toMatchObject({
      seconds: 125,
      budgetSeconds: 120,
      recordedSeconds: 87,
      overBudget: 5,
      growthWarning: true,
      action: "required",
    });
    expect(result.warnings).toContain(
      "total: 125 s, 44 % over the recorded 87 s, 5 s over the 120 s budget",
    );
  });

  it.each([
    ["browser worker count", { browser: 3 }, "worker counts or scheduling differ from the reference"],
    ["pure worker count", { pure: 1 }, "worker counts or scheduling differ from the reference"],
    ["unit scheduling", { unitSchedule: "phased" }, "worker counts or scheduling differ from the reference"],
    ["retry", { retried: true }, "run retried with reduced workers"],
  ] as const)("keeps references separate by %s", (_name, change, comparisonSkipped) => {
    const result = evaluateLaneBudgets([{ lane: "browser", seconds: 40 }], "fixture-host", baseConfig, {
      totalSeconds: 87, selection: fixtureSelection, workers: { ...workers, ...change },
    });
    expect(result.lanes[0]).toMatchObject({ recordedSeconds: null, comparisonSkipped });
    expect(result.total.recordedSeconds).toBeNull();
    expect(result.total.fingerprint).not.toBe(laneReferenceFingerprint(fixtureSelection, workers));
  });
});

describe("config/gate/lane-budgets.json structure", () => {
  it("binds stored selections and worker profiles to consistent fingerprints", () => {
    const config = readConfig();
    const paths = Object.values(config.recorded[referenceHost]!).map(reference => reference.path);
    expect(new Set(paths)).toEqual(new Set(Object.values(canonicalPaths)));
    const codeLanes = createChangeLaneRun({} as never).lanes.map(row => row.lane).sort();
    for (const references of Object.values(config.recorded)) {
      for (const [fingerprint, reference] of Object.entries(references)) {
        expect(fingerprint, reference.path).toBe(laneReferenceFingerprint(reference.selection, reference.workers));
        expect(Object.keys(reference.lanes).sort()).toEqual(codeLanes);
      }
    }
  });

  it.runIf(process.env.GATE_NIGHTLY_BUDGET_DRIFT === "1")("detects nightly drift in recorded lane selections", () => {
    const references = Object.entries(readConfig().recorded);
    const paths = new Set(references.flatMap(([, byFingerprint]) => Object.values(byFingerprint).map(reference => reference.path)));
    const selections = new Map([...paths].map(path => [path, repositorySelection(path, true).selection]));
    for (const [role, byFingerprint] of references) {
      for (const reference of Object.values(byFingerprint)) {
        expect(reference.selection, `Recorded lane selection drift: ${role} / ${reference.path}`).toEqual(selections.get(reference.path));
      }
    }
  }, 210_000);
});

describe("config/prstats.schema.json gates[].lanes", () => {
  it("keeps existing gate rows without lanes valid and accepts enriched lane rows", () => {
    const schema = JSON.parse(readFileSync("config/prstats.schema.json", "utf8")) as {
      properties: {
        gates: {
          items: {
            required: string[];
            properties: {
              lanes?: {
                type: string[];
                items: {
                  required: string[];
                  additionalProperties: boolean;
                  properties: Record<string, unknown>;
                };
              };
            };
          };
        };
      };
    };
    const gateItem = schema.properties.gates.items;
    expect(gateItem.required).not.toContain("lanes");
    expect(gateItem.properties.lanes).toBeDefined();
    expect(gateItem.properties.lanes?.type).toEqual(["array", "null"]);
    expect(gateItem.properties.lanes?.items.additionalProperties).toBe(false);
    expect(gateItem.properties.lanes?.items.required).toEqual([
      "lane",
      "seconds",
      "tests",
      "files",
      "budgetSeconds",
      "recordedSeconds",
      "overBudget",
      "growthWarning",
    ]);
  });
});
