import { describe, expect, it } from "vitest";
import { z } from "zod";
import { changeBrowserWorkers, gateConcurrency, gateConcurrencySchema } from "./gate-concurrency";
import contract from "./gate-evidence.json" with { type: "json" };

function flattenDecisionSchema(schema: z.ZodType, path = ""): [string, z.ZodType][] {
  expect(schema.safeParse(undefined).success, `${path || "decision"} must be required`).toBe(false);
  if (!(schema instanceof z.ZodObject)) return [[path, schema]];
  expect(Object.keys(schema.shape).length, `${path || "decision"} has no leaves in the descriptor`).toBeGreaterThan(0);
  return Object.entries<z.ZodType>(schema.shape).flatMap(([key, field]) =>
    flattenDecisionSchema(field, path ? `${path}.${key}` : key));
}

function expectConcurrencyDescriptor(schema: z.ZodType) {
  const { positiveIntegers, booleans, enums, strings } = contract.concurrencyDecision;
  const expectedFields = [
    ...positiveIntegers.map(path => [path, z.number().int().positive()] as const),
    ...booleans.map(path => [path, z.boolean()] as const),
    ...Object.entries(enums).map(([path, values]) => [path, z.enum(values)] as const),
    ...strings.map(path => [path, z.string()] as const),
  ];
  const actualFields = flattenDecisionSchema(schema);
  expect(actualFields.map(([path]) => path).sort()).toEqual(expectedFields.map(([path]) => path).sort());
  expect(Object.fromEntries(actualFields.map(([path, field]) => [path, z.toJSONSchema(field)])))
    .toEqual(Object.fromEntries(expectedFields.map(([path, field]) => [path, z.toJSONSchema(field)])));
}

it("matches the concurrency decision descriptor to the Zod schema", () => {
  expectConcurrencyDescriptor(gateConcurrencySchema);
});

it("detects an empty object missing from the concurrency descriptor", () => {
  expect(() => expectConcurrencyDescriptor(gateConcurrencySchema.extend({ metadata: z.object({}) })))
    .toThrow(/metadata/);
});

describe("gate CPU budget (#286)", () => {
  it.each([
    [1, 1, 1, 1, 1, "sequential", "serial"],
    [3, 2, 1, 1, 1, "sequential", "serial"],
    [4, 3, 2, 2, 2, "sequential", "serial"],
    [5, 2, 1, 1, 2, "concurrent", "serial"],
    [6, 3, 2, 1, 2, "concurrent", "serial"],
    [8, 5, 4, 2, 2, "concurrent", "concurrent"],
    [9, 6, 5, 3, 3, "concurrent", "concurrent"],
    [10, 7, 6, 3, 3, "concurrent", "concurrent"],
    [16, 12, 11, 3, 3, "concurrent", "concurrent"],
  ])("budgets %i CPUs as browsers %i/%i, unit groups %i, DB forks %i, %s lanes and %s F-19", (cpus, global, chromium, groups, db, laneMode, f19Mode) => {
    expect(gateConcurrency(cpus)).toEqual({
      availableCpus: cpus,
      playwright: { global, chromium },
      serialUnitGroups: groups,
      dbIsolatedWorkers: db,
      overlapUnitWork: cpus >= 9,
      overlapDbWithSerial: cpus === 6 && groups === 1,
      laneMode,
      f19: { mode: f19Mode, cpus, threshold: 8, reason: expect.stringMatching(/\S/) },
      reason: expect.stringMatching(/\S/),
    });
  });

  it.each([[9, 6, 5], [10, 7, 7]])("prioritizes the full browser gate when the budget allows (%i CPUs)", (cpus, global, chromium) => {
    expect(gateConcurrency(cpus, { prioritizeBrowserWorkflows: true }).playwright).toEqual({ global, chromium });
  });

  it.each([["1", 1, 1], ["3", 3, 2], ["7", 7, 6]])("applies browser override %s without changing unit or lane limits", (override, global, chromium) => {
    expect(gateConcurrency(4, { playwrightWorkers: override })).toMatchObject({
      playwright: { global, chromium },
      serialUnitGroups: 2,
      dbIsolatedWorkers: 2,
      laneMode: "sequential",
      reason: expect.stringContaining("SCOPESIGMA_E2E_WORKERS"),
    });
  });

  it.each([[8, "2", 1, 2], [8, "20", 10, 2], [10, "4", 2, 3]])("replaces the automatic unit CPU budget on %i CPUs (override %s)", (cpus, unitCpus, groups, db) => {
    expect(gateConcurrency(cpus, { unitCpus })).toMatchObject({
      serialUnitGroups: groups,
      dbIsolatedWorkers: db,
      overlapUnitWork: cpus >= 9,
      overlapDbWithSerial: cpus === 6 && groups === 1,
      playwright: gateConcurrency(cpus).playwright,
      laneMode: gateConcurrency(cpus).laneMode,
      reason: expect.stringContaining("SCOPESIGMA_UNIT_CPUS"),
    });
  });

  it("applies both diagnostic overrides independently and rejects an invalid unit CPU count", () => {
    expect(gateConcurrency(8, { unitCpus: "2", playwrightWorkers: "1" })).toMatchObject({
      playwright: { global: 1, chromium: 1 },
      serialUnitGroups: 1,
      dbIsolatedWorkers: 2,
      laneMode: "concurrent",
    });
    expect(() => gateConcurrency(6, { unitCpus: "1.5" })).toThrow(/SCOPESIGMA_UNIT_CPUS/);
  });

  it.each([
    [7, undefined, "serial", "7 available CPUs are below threshold 8"],
    [8, undefined, "concurrent", "8 available CPUs meet threshold 8"],
    [10, "serial", "serial", "measurement override GATE_F19_MODE=serial"],
    [6, "concurrent", "concurrent", "measurement override GATE_F19_MODE=concurrent"],
  ] as const)("records the F-19 decision on %i CPUs (override %s)", (cpus, f19Mode, mode, reason) => {
    expect(gateConcurrency(cpus, { f19Mode }).f19).toEqual({ mode, cpus, threshold: 8, reason });
  });

  it("rejects unsupported F-19 measurement overrides", () => {
    for (const f19Mode of ["typo", ""]) expect(() => gateConcurrency(10, { f19Mode })).toThrow("GATE_F19_MODE");
  });

  it("rejects a malformed browser override", () => {
    expect(() => gateConcurrency(4, { playwrightWorkers: "1.5" })).toThrow(/SCOPESIGMA_E2E_WORKERS/);
  });

  it.each(["", "0", " 3 ", "0x6", "6e0", "9007199254740992"])(
    "rejects malformed unit override %j on a 6-CPU host", unitCpus => {
      expect(() => gateConcurrency(6, { unitCpus })).toThrow(/SCOPESIGMA_UNIT_CPUS.*positive safe integer/);
    },
  );

  it.each([0, 1.5, NaN])("rejects invalid detected CPU count %s", cpus => {
    expect(() => gateConcurrency(cpus)).toThrow(/CPU/);
  });
});

describe("change gate browser budget (#856)", () => {
  it.each([
    [4, undefined, 3],
    [8, undefined, 6],
    [10, undefined, 6],
    [8, "2", 2],
  ] as const)("gives %i CPUs with override %s a budget of %i workers", (cpus, override, expected) => {
    expect(changeBrowserWorkers(cpus, override)).toBe(expected);
  });

  it("rejects an invalid host worker override", () => {
    expect(() => changeBrowserWorkers(8, "0")).toThrow("SCOPESIGMA_E2E_WORKERS must be a positive safe integer.");
  });
});
