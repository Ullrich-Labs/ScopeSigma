// Pure calculation modules under src/domain: mutation proof is required here (D-196).
// Shared by config/stryker.config.mjs and scripts/dev/check-test-budget.mjs.
export const pureCalculationDirectories = [
  "calculators", "rollups", "delta", "phases", "resources", "estimation",
];
