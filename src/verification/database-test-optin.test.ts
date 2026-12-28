import { expect, it } from "vitest";
import { gateTestEnvironment } from "./gate-environment";
import { adHocDatabaseOptIn, databaseTestDecision, requireDatabaseUrls, REQUIRE_DATABASE_TESTS_VARIABLE, shouldRunDatabaseTests } from "./database-test-optin";

const url = "postgresql://test:secret@postgres:5432/unit";

it("runs when every required database URL is configured", () => {
  expect(databaseTestDecision({}, { TEST_DATABASE_URL: url })).toEqual({ run: true, reason: null, skipForbidden: true });
  expect(databaseTestDecision({ requires: ["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"] }, { TEST_DATABASE_URL: url, APP_TEST_DATABASE_URL: url }).run).toBe(true);
});

it("skips with one line naming the missing database URL outside the gate", () => {
  const lines: string[] = [];
  expect(shouldRunDatabaseTests({}, { TEST_DATABASE_URL: "  " }, line => lines.push(line))).toBe(false);
  expect(lines).toEqual(["[database-test] SKIPPED: missing database URL (TEST_DATABASE_URL); set it to run these database tests."]);
});

it.each([
  ["the gate requires database tests", { [REQUIRE_DATABASE_TESTS_VARIABLE]: "1" }, "TEST_DATABASE_URL"],
  ["another database URL is configured", { DATABASE_ADMIN_URL: url }, "TEST_DATABASE_URL"],
  ["only the application DATABASE_URL is configured", { DATABASE_URL: url }, "TEST_DATABASE_URL"],
  ["only part of the required URLs is configured", { TEST_DATABASE_URL: url }, "APP_TEST_DATABASE_URL"],
])("fails instead of skipping when %s", (_case, env, missing) => {
  const report = (line: string) => { throw new Error(`unexpected skip line: ${line}`); };
  expect(() => shouldRunDatabaseTests({ requires: ["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"] }, env, report))
    .toThrow(`skipped under the gate or while a database URL is configured: missing database URL (${missing}`);
});

it("is required by both gate runners", () => {
  expect(gateTestEnvironment).toMatchObject({ [REQUIRE_DATABASE_TESTS_VARIABLE]: "1" });
});

it.each([
  "const databaseDescribe = process.env.TEST_DATABASE_URL ? describe.sequential : describe.skip;",
  "const databaseDescribe = testDatabaseUrl ? describe.sequential : describe.skip;",
  "const db = process.env.TEST_DATABASE_URL ? describe : describe.skip;",
  "const db=process.env.TEST_DATABASE_URL?it:it.skip;",
  "const db = hasDb ? test.concurrent : test.skip;",
  "it.skipIf(!process.env.APP_TEST_DATABASE_URL)(\"case\", () => {});",
  "describe.runIf(Boolean(databaseUrl))(\"suite\", () => {});",
])("recognizes the ad-hoc opt-in idiom %s", line => {
  expect(adHocDatabaseOptIn(`import { it } from "vitest";\n${line}\n`)).toEqual([2]);
});

it("recognizes the ad-hoc opt-in idiom across line breaks", () => {
  const source = 'import { describe } from "vitest";\nconst suite = process.env.TEST_DATABASE_URL\n  ? describe.sequential\n  : describe.skip;\n';
  expect(adHocDatabaseOptIn(source)).toEqual([3]);
});

it("recognizes a destructured database URL aliased into runIf", () => {
  const source = 'import { it } from "vitest";\nconst { TEST_DATABASE_URL: dbUrl } = process.env;\nit.runIf(dbUrl)("queries database", async () => {});\n';
  expect(adHocDatabaseOptIn(source)).toEqual([3]);
});

it("lets global setups fail with the missing database URLs named, never skip", () => {
  expect(requireDatabaseUrls(["TEST_DATABASE_URL", "DATABASE_ADMIN_URL"], { TEST_DATABASE_URL: url, DATABASE_ADMIN_URL: url }, "Unit tests"))
    .toEqual({ TEST_DATABASE_URL: url, DATABASE_ADMIN_URL: url });
  expect(() => requireDatabaseUrls(["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"], { TEST_DATABASE_URL: url, APP_TEST_DATABASE_URL: "" }, "Unit tests"))
    .toThrow("Unit tests require database URLs; missing database URL (APP_TEST_DATABASE_URL). Database tests cannot be silently skipped.");
});
