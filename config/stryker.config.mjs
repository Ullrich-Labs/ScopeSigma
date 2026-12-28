// Mutation testing of the pure domain modules (`pnpm test:mutation`). Dev tooling only:
// not part of `pnpm test`, `pnpm verify` or the gate. Run it inside the task's quality
// container under the host gate lock; reports go to the ignored reports/mutation/.
// Run from the repository root (`stryker run config/stryker.config.mjs`): Stryker resolves
// every path below against the working directory, not this file.
import { pureCalculationDirectories } from "../scripts/dev/pure-calculation-directories.mjs";

/** @type {import("@stryker-mutator/api/core").PartialStrykerOptions} */
const config = {
  // pnpm's strict layout hides the runner from Stryker's default "@stryker-mutator/*" glob.
  plugins: ["@stryker-mutator/vitest-runner"],
  testRunner: "vitest",
  vitest: { configFile: "config/vitest.domain-mutation.config.ts" },
  coverageAnalysis: "perTest",
  // The host is a shared 6-core machine.
  concurrency: 4,
  mutate: [
    ...pureCalculationDirectories.map(directory => `src/domain/${directory}/**/*.ts`),
    "src/domain/decimal.ts",
    "!src/domain/**/*.test.ts",
    "!src/domain/**/*fixture*.ts",
    // types.ts holds type declarations and the CalculatorInputError class (exercised via callers);
    // the other entries are pure re-export barrels with no mutable behaviour.
    "!src/domain/calculators/types.ts",
    "!src/domain/calculators/index.ts",
    "!src/domain/calculators/direct-hours.ts",
    "!src/domain/calculators/legacy-lookups.ts",
    "!src/domain/calculators/legacy-psp.ts",
  ],
  reporters: ["clear-text", "html", "json", "progress"],
  htmlReporter: { fileName: "reports/mutation/mutation.html" },
  jsonReporter: { fileName: "reports/mutation/mutation.json" },
  // Keep docs/templates/ for domain fixtures. Ordered negation re-includes that
  // directory while /docs/* prunes the other documentation from the sandbox.
  ignorePatterns: ["/docs/*", "!/docs/templates", "/reports", "/public", "/tests", "/input", "/drizzle"],
  tempDirName: ".stryker-tmp",
  cleanTempDir: "always",
  timeoutMS: 10_000,
};

export default config;
