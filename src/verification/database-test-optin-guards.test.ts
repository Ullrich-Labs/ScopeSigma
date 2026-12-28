import { readFileSync, readdirSync } from "node:fs";
import { expect, it } from "vitest";
import { adHocDatabaseOptIn, bypassesDatabaseTestHelper } from "./database-test-optin";

// Ticket #726: repository guards over database test files and their shared
// helper. These cases name and read database test support, so they stay out
// of the pure group; the decision logic itself is tested in database-test-optin.test.ts.

it("treats a destructured database URL read as a database test file", () => {
  expect(bypassesDatabaseTestHelper('import { it } from "vitest";\nconst { TEST_DATABASE_URL: dbUrl } = process.env;\nit.runIf(dbUrl)("q", async () => {});\n')).toBe(true);
});

it.each([
  'import { databaseTestsEnabled } from "../../tests/helpers/database-test";\nit.runIf(databaseTestsEnabled({ requires: ["APP_TEST_DATABASE_URL"] }))("case", () => {});',
  'import { databaseTestsEnabled } from "../../tests/helpers/database-test";\nconst enabled = databaseTestsEnabled();\nit.skipIf(!enabled)("case", () => {});',
  'import { requireDatabase } from "../../tests/helpers/database-test";\nconst platformCasesSkipped = platformCasesUnavailable("x.test.ts", "tmpfs");\nit.skipIf(platformCasesSkipped)("case", () => {});',
  'const skip = process.platform === "win32";\nit.skipIf(skip)("non-database case", () => {});',
])("accepts conditions produced by an allowed decision function or outside database files: %s", source => {
  expect(adHocDatabaseOptIn(source)).toEqual([]);
});

it.each([
  'import { requireDatabase } from "../../tests/helpers/database-test";\nconst skip = process.platform === "win32";\nit.skipIf(skip)("case", () => {});',
  'import { requireDatabase } from "../../tests/helpers/database-test";\nconst enabled = Boolean(process.env.CI);\ndescribe.runIf(enabled)("suite", () => {});',
])("rejects any other condition in a database test file: %s", source => {
  expect(adHocDatabaseOptIn(source)).toHaveLength(1);
});

it.each([
  ['new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL });', true],
  ['const { DATABASE_ADMIN_URL: admin } = process.env;', true],
  ['new URL(process.env["DATABASE_ADMIN_URL"]!);', true],
  ['import { requireDatabase } from "../../tests/helpers/database-test";\nnew Pool({ connectionString: process.env.TEST_DATABASE_URL });', false],
  ['const unrelated = process.env.SCOPESIGMA_SIGN_IN;', false],
])("flags a database URL read without the shared helper: %s", (source, bypasses) => {
  expect(bypassesDatabaseTestHelper(source)).toBe(bypasses);
});

// Fixture strings or stubbed URLs only; these files never connect to a database.
const DATABASE_URL_FIXTURE_FILES = new Set([
  "verification/database-test-optin.test.ts", "verification/database-test-optin-guards.test.ts", "verification/restore-drill.test.ts", "verification/unit-test-groups.test.ts",
  "verification/verify-tiered.test.ts", "verification/verify.test.ts",
]);

it("routes every unit test file that reads a database URL through the shared helper", () => {
  const files = readdirSync("src", { recursive: true, encoding: "utf8" })
    .filter(file => file.endsWith(".test.ts") && !DATABASE_URL_FIXTURE_FILES.has(file));
  const bypassing = files.filter(file => bypassesDatabaseTestHelper(readFileSync(`src/${file}`, "utf8"))).map(file => `src/${file}`);
  expect(bypassing, "use requireDatabase/describeWithDatabase/itWithDatabase from tests/helpers/database-test.ts").toEqual([]);
});

it("leaves no ad-hoc database opt-in idiom in any unit test file", () => {
  const files = readdirSync("src", { recursive: true, encoding: "utf8" })
    .filter(file => file.endsWith(".test.ts") && !DATABASE_URL_FIXTURE_FILES.has(file));
  const findings = files.flatMap(file => adHocDatabaseOptIn(readFileSync(`src/${file}`, "utf8")).map(line => `src/${file}:${line}`));
  expect(findings, "use describeWithDatabase/itWithDatabase from tests/helpers/database-test.ts").toEqual([]);
});

it("routes every database test global setup through the shared helper", () => {
  for (const setup of ["tests/vitest-db-global-setup.ts", "tests/vitest-global-setup.ts"]) {
    expect(readFileSync(setup, "utf8"), setup).toContain("requireDatabaseUrls(");
  }
});
