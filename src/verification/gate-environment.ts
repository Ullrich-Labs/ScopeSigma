// Set by both gate runners so local CI settings cannot allow focused tests
// or silently skip database tests.
export const gateTestEnvironment = {
  SCOPESIGMA_FORBID_FOCUSED_TESTS: "1",
  SCOPESIGMA_REQUIRE_DATABASE_TESTS: "1",
} as const;

/** Change-tier selection must never narrow a full verification command. */
export function fullGateEnvironment(environment: Readonly<NodeJS.ProcessEnv>): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = { ...environment, ...gateTestEnvironment };
  delete result.E2E_GROUPS;
  delete result.GATE_UNIT_PLAN;
  return result;
}

/** Full-gate browser logins belong exclusively to this run, not to unit/recovery fixtures. */
export function e2eGateEnvironment(environment: Readonly<NodeJS.ProcessEnv>, nonce: string): NodeJS.ProcessEnv {
  if (!/^[0-9a-f]{32}$/.test(nonce)) throw new Error("Gate role nonce must be 32 lowercase hexadecimal characters.");
  const result = { ...environment };
  const appRole = `gate_e2e_app_${nonce}`;
  for (const variable of ["E2E_APP_DATABASE_URL", "E2E_FRESH_APP_DATABASE_URL"] as const) {
    if (!environment[variable]) throw new Error(`Full-gate role isolation requires ${variable}.`);
    const url = new URL(environment[variable]);
    if (url.searchParams.has("user") || url.searchParams.has("password")) throw new Error(`${variable} must not override credentials in URL query parameters.`);
    url.username = appRole;
    result[variable] = url.toString();
  }
  if (!environment.PURGE_DB_USER || !environment.PURGE_DB_PASSWORD) throw new Error("Full-gate role isolation requires PURGE_DB_USER and PURGE_DB_PASSWORD.");
  result.APP_DB_USER = appRole;
  result.PURGE_DB_USER = `gate_e2e_purge_${nonce}`;
  return result;
}
