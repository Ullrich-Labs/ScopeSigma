import { describe, it } from "vitest";
import { requireDatabaseUrls, shouldRunDatabaseTests, type DatabaseTestOptions, type DatabaseTestUrlVariable } from "../../src/verification/database-test-optin";

// Ticket #726: every database test file decides opt-in here. A skip prints one
// line naming the missing database URL; under the gate, or while any database
// URL is configured, a missing URL fails the file instead of skipping it.

const run = (options: DatabaseTestOptions) => shouldRunDatabaseTests(options, process.env, line => console.warn(line));

/** The helper's decision as a boolean, for it.runIf / it.skipIf conditions. */
export function databaseTestsEnabled(options: DatabaseTestOptions = {}) {
  return run(options);
}

export function describeWithDatabase(options: DatabaseTestOptions = {}) {
  const active = options.sequential === false ? describe : describe.sequential;
  return run(options) ? active : describe.skip;
}

export function itWithDatabase(options: DatabaseTestOptions = {}) {
  return run(options) ? it : it.skip;
}

/** For files that always need the database: fails at collection, naming the missing URLs, instead of connecting or skipping. */
export function requireDatabase(requires: readonly DatabaseTestUrlVariable[] = ["TEST_DATABASE_URL"]) {
  requireDatabaseUrls(requires, process.env, "This database test file");
}
