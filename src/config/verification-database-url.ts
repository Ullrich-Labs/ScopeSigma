type Environment = Readonly<Record<string, string | undefined>>;

export const libpqConnectionOverrides = ["PGHOST", "PGHOSTADDR", "PGPORT", "PGSERVICE", "PGDATABASE"] as const;

const composeService = /^(?:postgres|recovery-(?:source|test)-postgres|unit-[a-z][a-z0-9-]{0,31}-postgres)(?::5432)?$/;
const loopbackEndpoint = /^(?:127\.0\.0\.([1-9][0-9]{0,2})|\[::1\]):([1-9][0-9]{0,4})$/;
const nativeUri = /^postgres(?:ql)?:\/\/([A-Za-z0-9._~!$&'()*+,;=:%-]+)@([^/@]+)(\/[A-Za-z0-9._~!$&'()*+,;=:@%-]+)$/;

/** Match an endpoint supplied by the isolated environment, independently of the URL. */
export function verificationDatabaseEndpoint(value: string, endpoint: string): URL | undefined {
  if (/[?#\s]/.test(value)) return;
  const url = URL.parse(value);
  if (!url || (url.protocol !== "postgres:" && url.protocol !== "postgresql:")) return;
  if (composeService.test(endpoint)) {
    if (url.host === (endpoint.endsWith(":5432") ? endpoint : `${endpoint}:5432`)) return url;
    return;
  }

  // Native callers must supply the exact task-owned endpoint. Reserve the default
  // PostgreSQL port and the live application port. Require exactly one literal
  // credential separator because libpq and WHATWG disagree on which one to use.
  const loopback = loopbackEndpoint.exec(endpoint);
  if (!loopback || (loopback[1] && Number(loopback[1]) > 254)
    || Number(loopback[2]) > 65535 || loopback[2] === "5432" || loopback[2] === "3000") return;
  const uri = nativeUri.exec(value);
  if (uri && uri[2] === endpoint && url.host === endpoint && uri[3] === url.pathname
    && !uri[1]?.includes("%00")) return url;
}

/** Parse only explicit PostgreSQL endpoints on the caller's isolated service. Connect using the returned URL. */
export function validateVerificationDatabaseUrl(environment: Environment, variable: string, endpoint: string, database?: string) {
  for (const override of libpqConnectionOverrides) {
    if (environment[override] !== undefined) {
      throw new Error(`Verification requires ${override} to be unset; use the explicit PostgreSQL URLs.`);
    }
  }
  const value = environment[variable];
  try {
    const url = value && verificationDatabaseEndpoint(value, endpoint);
    if (url) {
      const path = url.pathname.slice(1);
      const databaseName = decodeURIComponent(path);
      // node-postgres uses decodeURI, while database setup uses decodeURIComponent.
      // Require both consumers to see the name that preflight checks.
      if (decodeURIComponent(url.username) && decodeURIComponent(url.password)
        && databaseName && !databaseName.includes("\0") && Buffer.byteLength(databaseName) <= 63
        && decodeURI(path) === databaseName && (database === undefined || databaseName === database)
        && (composeService.test(endpoint) || databaseName !== "scopesigma")) {
        return { url, databaseName };
      }
    }
  } catch {
    // Parsing failures can contain credentials. Report only the expected endpoint.
  }
  const expected = composeService.test(endpoint) && !endpoint.endsWith(":5432") ? `${endpoint}:5432` : endpoint;
  throw new Error(`Verification requires ${variable} on ${expected}${database ? `/${database}` : ""} with credentials and no connection overrides.`);
}

const unitCloneDatabaseKeys = {
  admin: "UNIT_CLONE_DATABASE_ADMIN_URL",
  test: "UNIT_CLONE_TEST_DATABASE_URL",
  application: "UNIT_CLONE_APP_TEST_DATABASE_URL",
} as const;

export function hasUnitCloneDatabases(environment: Environment) {
  return Object.values(unitCloneDatabaseKeys).some(key => environment[key] !== undefined);
}

/** Only the dedicated service may be used when the unit projects overlap. */
export function validateUnitCloneDatabases(environment: Environment) {
  const host = "unit-db-isolated-postgres";
  const { url: admin } = validateVerificationDatabaseUrl(environment, unitCloneDatabaseKeys.admin, host, "postgres");
  const { url: test, databaseName } = validateVerificationDatabaseUrl(environment, unitCloneDatabaseKeys.test, host);
  const { url: application, databaseName: applicationDatabase } = validateVerificationDatabaseUrl(environment, unitCloneDatabaseKeys.application, host);
  if (databaseName !== applicationDatabase || !/^scopesigma_[a-z0-9_]{1,37}$/.test(databaseName)) {
    throw new Error("Unit clone connections require matching disposable test database names of at most 48 characters.");
  }
  return { admin, test, application };
}
