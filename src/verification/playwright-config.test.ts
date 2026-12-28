import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { matchesGlob } from "node:path";
import { isolatedBrowserGroups } from "./browser-isolation";
import { gateConcurrency } from "./gate-concurrency";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock(import("node:child_process"), async (importOriginal) => ({
  ...await importOriginal(),
  spawn: vi.fn(),
}));

vi.mock(import("node:os"), async (importOriginal) => {
  const os = await importOriginal();
  const availableParallelism = () => 4;
  const cpus = () => {
    throw new Error("Playwright must use the available CPU budget, not the host CPU list.");
  };
  return { ...os, availableParallelism, cpus, default: { ...os.default, availableParallelism, cpus } };
});

beforeEach(() => {
  vi.resetModules();
  vi.mocked(spawn).mockReset();
  vi.stubEnv("GATE_WORKER_PLAN", undefined);
  vi.stubEnv("SCOPESIGMA_E2E_WORKERS", undefined);
  vi.stubEnv("E2E_GROUPS", undefined);
});

function useGateWorkerPlan(global: number, chromium: number) {
  vi.stubEnv("GATE_WORKER_PLAN", JSON.stringify({
    ...gateConcurrency(4),
    playwright: { global, chromium },
  }));
}

afterEach(() => {
  vi.doUnmock(import("../../tests/e2e/admin-process"));
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("keeps standalone server sockets open beyond the longest browser test timeout", async () => {
  vi.stubEnv("KEEP_ALIVE_TIMEOUT", "5000");
  const { spawnBrowserServer } = await import("../../tests/e2e/standalone-server");

  spawnBrowserServer("postgresql://test.invalid/synthetic", 3100);

  expect(vi.mocked(spawn)).toHaveBeenCalledOnce();
  expect(vi.mocked(spawn).mock.lastCall?.[2]?.env?.KEEP_ALIVE_TIMEOUT).toBe("660000");
});

it("keeps the admin standalone server's sockets open as long as the browser test server's (#394)", async () => {
  vi.stubEnv("KEEP_ALIVE_TIMEOUT", "5000");
  vi.stubEnv("E2E_DATABASE_URL", "postgresql://test.invalid/scopesigma_synthetic_e2e");
  vi.stubEnv("E2E_APP_DATABASE_URL", "postgresql://test.invalid/scopesigma_synthetic_e2e");
  vi.doMock(import("../../tests/e2e/admin-process"), () => ({
    waitForAdminHealth: vi.fn(async () => undefined),
    stopAdminProcess: vi.fn(async () => undefined),
  }));
  const child = { stdout: { on: vi.fn() }, stderr: { on: vi.fn() }, once: vi.fn() };
  vi.mocked(spawn).mockReturnValueOnce(child as never);
  const { startAdminServer } = await import("../../tests/e2e/admin-server");

  await startAdminServer("synthetic-hash", 3101, "postgresql://test.invalid/purge");

  expect(vi.mocked(spawn)).toHaveBeenCalledOnce();
  expect(vi.mocked(spawn).mock.lastCall?.[2]?.env?.KEEP_ALIVE_TIMEOUT).toBe("660000");
});

describe("isolated browser scheduling (#275)", () => {
  it("uses a 3/2 budget on four available CPUs and has no project dependencies", async () => {
    const { default: config } = await import("../../config/playwright.config");
    expect(config.workers).toBe(3);
    expect(config.projects?.find(project => project.name === "chromium")?.workers).toBe(2);
    for (const project of config.projects ?? []) expect(project.dependencies ?? []).toEqual([]);
  });

  it("loads the config silently during unit tests and worker startup", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await import("../../config/playwright.config");
    expect(log).not.toHaveBeenCalled();
  });

  it("formats the automatic budget with the resolved global worker count", async () => {
    const { formatWorkerBudget } = await import("../../config/playwright.config");
    expect(formatWorkerBudget(3)).toBe("[playwright] CPUs=4 workers=3 chromium=2 source=automatic");
    expect(formatWorkerBudget(1)).toBe("[playwright] CPUs=4 workers=1 chromium=2 source=--workers");
  });

  it("identifies the environment override as the budget source", async () => {
    vi.stubEnv("SCOPESIGMA_E2E_WORKERS", "5");
    const { formatWorkerBudget } = await import("../../config/playwright.config");
    expect(formatWorkerBudget(5)).toBe("[playwright] CPUs=4 workers=5 chromium=4 source=SCOPESIGMA_E2E_WORKERS");
  });

  it("uses and reports the gate resource budget when the runner supplies a plan", async () => {
    vi.stubEnv("SCOPESIGMA_E2E_WORKERS", "7");
    useGateWorkerPlan(4, 3);
    const { formatWorkerBudget } = await import("../../config/playwright.config");
    const { default: gate } = await import("../../config/playwright.gate.config");
    expect(gate.workers).toBe(4);
    expect(gate.projects?.find(project => project.name === "chromium")?.workers).toBe(3);
    expect(formatWorkerBudget(4, gate.metadata?.workerBudget)).toBe("[playwright] CPUs=4 workers=4 chromium=3 source=gate resource budget");
  });
});

describe("full-gate browser scheduling (#325)", () => {
  it("keeps the standard projects and worker limits at the small-host budget", async () => {
    const { default: standard } = await import("../../config/playwright.config");
    const { default: gate } = await import("../../config/playwright.gate.config");
    expect(gate).toEqual(standard);
  });

  it.each(["standalone override", "gate plan"])("dispatches measured long workflows and isolated projects before the bulk of Chromium with a %s", async source => {
    if (source === "gate plan") useGateWorkerPlan(7, 7);
    else vi.stubEnv("SCOPESIGMA_E2E_WORKERS", "7");
    const { default: gate } = await import("../../config/playwright.gate.config");
    const projects = gate.projects ?? [];
    const long = projects[0]!;
    const main = projects.at(-1)!;
    expect(gate.workers).toBe(7);
    expect(gate.fullyParallel).toBe(true);
    expect(long).toMatchObject({
      name: "chromium-long-workflows",
      workers: 6,
      testMatch: expect.arrayContaining(["**/accessibility-recheck.spec.ts", "**/m6-user-guide.spec.ts", "**/axe-editors.spec.ts"]),
    });
    expect(main).toMatchObject({
      name: "chromium",
      workers: 7,
      testIgnore: expect.arrayContaining(Array.isArray(long.testMatch) ? long.testMatch : []),
      use: long.use,
    });
    const { default: standard } = await import("../../config/playwright.config");
    expect(projects.slice(1, -1)).toEqual(standard.projects?.filter(project => project.name !== "chromium"));
    for (const project of projects) expect(project.dependencies ?? []).toEqual([]);
  });

  it("matches one shared-server spec per long-workflow pattern and inherits the isolation exclusions", async () => {
    vi.stubEnv("SCOPESIGMA_E2E_WORKERS", "7");
    const { default: gate } = await import("../../config/playwright.gate.config");
    const { default: standard } = await import("../../config/playwright.config");
    const long = gate.projects!.find(project => project.name === "chromium-long-workflows")!;
    const chromium = standard.projects!.find(project => project.name === "chromium")!;
    expect(long.testIgnore).toEqual(chromium.testIgnore);
    const specs = readdirSync("tests/e2e", { recursive: true, encoding: "utf8" }).filter(file => file.endsWith(".spec.ts"));
    const excluded = isolatedBrowserGroups.flatMap(group => group.specs.map(spec => `**/${spec}`));
    for (const pattern of long.testMatch as string[]) {
      const matches = specs.filter(file => matchesGlob(file, pattern));
      expect(matches, pattern).toHaveLength(1);
      expect(["**/v0-acceptance/**", "**/fresh-server-calculators.spec.ts", ...excluded]
        .some(ignore => matchesGlob(matches[0]!, ignore)), pattern).toBe(false);
    }
  });
});

describe("change-gate browser selection (#856)", () => {
  it("passes one Playwright command and the selected groups to the runner", async () => {
    const { changeBrowserCommand } = await import("./browser-isolation");
    const { argv, env } = changeBrowserCommand({
      smokeTag: "@smoke",
      specs: ["tests/e2e/selected.spec.ts"],
      wholeSpecs: ["tests/e2e/changed.spec.ts"],
      isolated: ["entra-auth", "fresh-server"],
    });
    expect(argv.slice(0, -1)).toEqual(["pnpm", "test:e2e:gate", "--grep"]);
    expect(env).toEqual({ E2E_GROUPS: "entra-auth,fresh-server" });
    expect(argv.at(-1)).toBeTypeOf("string");
  });

  it.each([
    ["smoke outside the mapped files", "chromium unrelated.spec.ts example @smoke", true],
    ["core inside a mapped file", "chromium selected.spec.ts example @core", true],
    ["untagged in a changed file", "chromium changed.spec.ts example", true],
    ["core outside the mapped files", "chromium unrelated.spec.ts selected.spec.ts @core", false],
    ["untagged in a mapped file", "chromium selected.spec.ts example", false],
    ["a different tag with the smoke prefix", "chromium unrelated.spec.ts example @smoketest", false],
    ["a similar filename", "chromium changedXspec.ts example", false],
  ] as const)("filters %s", async (_behavior, title, expected) => {
    const { changeBrowserCommand } = await import("./browser-isolation");
    const { argv } = changeBrowserCommand({
      smokeTag: "@smoke", specs: ["tests/e2e/selected.spec.ts"],
      wholeSpecs: ["tests/e2e/changed.spec.ts"], isolated: [],
    });
    expect(new RegExp(argv.at(-1)!).test(title)).toBe(expected);
  });

  it.each([
    ["standalone selection", 3],
    ["gate plan", 4],
  ] as const)("uses only the shared and requested isolated projects in the change tier with a %s", async (source, workers) => {
    vi.stubEnv("E2E_GROUPS", "project-admin");
    if (source === "gate plan") useGateWorkerPlan(workers, workers);
    const { default: gate } = await import("../../config/playwright.gate.config");
    expect(gate.projects?.map(project => project.name)).toEqual(["chromium", "chromium-project-admin"]);
    expect(gate.workers).toBe(workers);
    expect(gate.projects?.[0]?.workers).toBe(workers);
  });

  it("keeps the complete gate's command and project inventory when selection is unset", async () => {
    vi.stubEnv("E2E_GROUPS", undefined);
    vi.stubEnv("SCOPESIGMA_E2E_WORKERS", "7");
    const { default: gate } = await import("../../config/playwright.gate.config");
    const { verificationCommands } = await import("./gate-evidence");
    const { scripts } = (await import("../../package.json")).default;
    expect(verificationCommands).toContain("pnpm test:e2e:gate");
    expect(scripts["test:e2e:gate"]).toBe("playwright test --config config/playwright.gate.config.ts");
    expect(gate.grep).toBeUndefined();
    expect(gate.projects?.map(project => project.name)).toEqual([
      "chromium-long-workflows", "chromium-fresh-server", "chromium-backup",
      "chromium-guided-tour", "chromium-project-setup", "chromium-project-admin",
      "chromium-project-import", "chromium-project-refresh", "chromium-configured-calculators",
      "chromium-entra-auth", "chromium-staffing", "chromium",
    ]);
  });
});
