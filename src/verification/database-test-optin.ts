// Ticket #726: the one decision whether database test files run. Kept free of
// Vitest and database imports so a pure test can pin it; the describe/it
// wrappers live in tests/helpers/database-test.ts.

export type DatabaseTestUrlVariable = "TEST_DATABASE_URL" | "APP_TEST_DATABASE_URL" | "DATABASE_ADMIN_URL";

export interface DatabaseTestOptions {
  /** Database URL variables the file needs. Defaults to ["TEST_DATABASE_URL"]. */
  readonly requires?: readonly DatabaseTestUrlVariable[];
  /** describeWithDatabase uses describe.sequential unless this is false. */
  readonly sequential?: boolean;
}

export interface DatabaseTestDecision {
  readonly run: boolean;
  /** Why the tests do not run; null when they run. */
  readonly reason: string | null;
  /** A skip is a failure: the gate requires database tests or a database URL is configured. */
  readonly skipForbidden: boolean;
}

/** Set by both gate runners through gateTestEnvironment. */
export const REQUIRE_DATABASE_TESTS_VARIABLE = "SCOPESIGMA_REQUIRE_DATABASE_TESTS";

// Any configured database URL (DATABASE_URL, TEST_DATABASE_URL, E2E_APP_DATABASE_URL,
// DATABASE_ADMIN_URL, ...) means a database is present, so a skip is not allowed.
const DATABASE_URL_VARIABLE = /(?:^|_)DATABASE(?:_ADMIN)?_URL$/;

const configured = (value: string | undefined) => typeof value === "string" && value.trim().length > 0;

export function databaseTestDecision(options: DatabaseTestOptions, env: Readonly<Record<string, string | undefined>>): DatabaseTestDecision {
  const required = options.requires?.length ? options.requires : ["TEST_DATABASE_URL" as const];
  const missing = required.filter(variable => !configured(env[variable]));
  const skipForbidden = env[REQUIRE_DATABASE_TESTS_VARIABLE] === "1" || Object.entries(env).some(([variable, value]) => DATABASE_URL_VARIABLE.test(variable) && configured(value));
  if (missing.length === 0) return { run: true, reason: null, skipForbidden };
  return { run: false, reason: `missing database URL (${missing.join(", ")})`, skipForbidden };
}

/** Whether the database tests run; reports one skip line, or throws when a skip is forbidden. */
export function shouldRunDatabaseTests(
  options: DatabaseTestOptions,
  env: Readonly<Record<string, string | undefined>>,
  report: (line: string) => void,
): boolean {
  const decision = databaseTestDecision(options, env);
  if (decision.run) return true;
  if (decision.skipForbidden) {
    throw new Error(`Database tests cannot be skipped under the gate or while a database URL is configured: ${decision.reason}.`);
  }
  report(`[database-test] SKIPPED: ${decision.reason}; set it to run these database tests.`);
  return false;
}

/**
 * The database URLs a test project's global setup needs, or a thrown error naming
 * the missing ones. Global setups never skip: a missing URL fails the run.
 */
export function requireDatabaseUrls<const Variables extends readonly DatabaseTestUrlVariable[]>(
  variables: Variables,
  env: Readonly<Record<string, string | undefined>>,
  purpose: string,
): Record<Variables[number], string> {
  const missing = variables.filter(variable => !configured(env[variable]));
  if (missing.length) throw new Error(`${purpose} require database URLs; missing database URL (${missing.join(", ")}). Database tests cannot be silently skipped.`);
  return Object.fromEntries(variables.map(variable => [variable, env[variable]!])) as Record<Variables[number], string>;
}

const DATABASE_URL_NAME = /\b(?:TEST_DATABASE_URL|APP_TEST_DATABASE_URL|DATABASE_ADMIN_URL)\b/;
const SHARED_HELPER_IMPORT = /from\s+["'][./]*tests\/helpers\/database-test["']/;

/** A database test file reads a database URL (directly, by key or destructured) or uses the shared helper. */
export function isDatabaseTestSource(source: string): boolean {
  return (/\bprocess\.env\b/.test(source) && DATABASE_URL_NAME.test(source)) || SHARED_HELPER_IMPORT.test(source);
}

/** A test file that reads a database URL must decide through the shared helper. */
export function bypassesDatabaseTestHelper(source: string): boolean {
  return isDatabaseTestSource(source) && !SHARED_HELPER_IMPORT.test(source);
}

/**
 * The only functions whose result may decide a conditional skip in a database
 * test file: the shared helper's boolean decision, and the platform helper that
 * records and prints its own skips. Never a pattern of variable names.
 */
export const ALLOWED_SKIP_CONDITION_FUNCTIONS = ["databaseTestsEnabled", "platformCasesUnavailable"] as const;

const ENVIRONMENT_TERNARY_SKIP = /\?\s*(?:describe|it|test)(?:\.sequential|\.concurrent)?\s*:\s*(?:describe|it|test)\.skip\b/g;
const CONDITIONAL_SKIP = /\.(?:skipIf|runIf)\s*\(/g;
const ALLOWED_CALL = new RegExp(`^!?\\s*(?:${ALLOWED_SKIP_CONDITION_FUNCTIONS.join("|")})\\s*\\(`);

const lineOf = (source: string, index: number) => source.slice(0, index).split("\n").length;

/** The balanced argument text of a call whose opening parenthesis ends at `open`. */
function callArgument(source: string, open: number): string {
  let depth = 1, index = open;
  while (index < source.length && depth > 0) {
    const character = source[index++];
    if (character === "(") depth += 1;
    else if (character === ")") depth -= 1;
  }
  return source.slice(open, index - 1).trim();
}

/** Identifiers initialised in this file from an allowed decision function. */
function allowedConditionNames(source: string): Set<string> {
  const declaration = new RegExp(`\\b(?:const|let)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*(?:${ALLOWED_SKIP_CONDITION_FUNCTIONS.join("|")})\\s*\\(`, "g");
  return new Set([...source.matchAll(declaration)].map(match => match[1]!));
}

/**
 * Lines that decide database opt-in without the shared helper; matches span line breaks.
 * Any environment ternary that picks a skipped describe/it/test counts; so does every
 * skipIf/runIf in a database test file (or naming a database anywhere) whose condition
 * is not produced by an allowed decision function, directly or through a const
 * initialised from one.
 */
export function adHocDatabaseOptIn(source: string): number[] {
  const lines = [...source.matchAll(ENVIRONMENT_TERNARY_SKIP)].map(match => lineOf(source, match.index));
  const databaseFile = isDatabaseTestSource(source), allowedNames = allowedConditionNames(source);
  for (const match of source.matchAll(CONDITIONAL_SKIP)) {
    const condition = callArgument(source, match.index + match[0].length);
    if (!databaseFile && !/database/i.test(condition)) continue;
    if (!ALLOWED_CALL.test(condition) && !allowedNames.has(condition.replace(/^!\s*/, ""))) lines.push(lineOf(source, match.index));
  }
  return [...new Set(lines)].sort((a, b) => a - b);
}
