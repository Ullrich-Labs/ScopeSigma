import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypeScript from "eslint-config-next/typescript";
import vitest from "@vitest/eslint-plugin";

export default defineConfig([
  ...nextVitals,
  ...nextTypeScript,
  {
    files: ["**/*.test.{js,jsx,ts,tsx,mjs,mts,cjs,cts}", "**/*.spec.{js,jsx,ts,tsx,mjs,mts,cjs,cts}"],
    ignores: ["tests/e2e/**"],
    plugins: { vitest },
    rules: {
      "vitest/expect-expect": "error",
      // Vitest accepts an optional assertion message after the actual value.
      "vitest/valid-expect": ["error", { maxArgs: 2 }],
      "vitest/no-identical-title": "error",
      "vitest/no-conditional-expect": "error",
      "vitest/no-disabled-tests": "error",
      "vitest/no-focused-tests": "error",
    },
  },
  globalIgnores([
    ".next/**",
    ".recovery-worker*/**",
    ".server-hooks/**",
    "coverage/**",
    ".stryker-tmp/**",
    "reports/mutation/**",
    "drizzle/**",
    "playwright-report/**",
    "test-results/**",
    // Operator guide tooling runs inside the quality container, not the app.
    "docs/user-guides/operator-testing/**",
    // Promotion material build tooling and sketches (docs only), not app code.
    "docs/promotion/**",
    // README screenshot capture kit (#71), same container-only CommonJS tooling.
    "docs/assets/readme/capture/**",
  ]),
]);
