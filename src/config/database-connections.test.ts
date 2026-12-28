import { describe, expect, it } from "vitest";
import { databaseConnectionsMatch, localPurgePassword, purgeConnectionProblem } from "./database-connections";

const app = "postgresql://app:private@app-host:5432/scopesigma";
const purge = "postgresql://purge:another@app-host/scopesigma";
describe("purge destination comparison", () => {
  it.each([purge, purge.replace("app-host", "APP-HOST"), purge.replace("postgresql:", "postgres:"), purge.replace("/scopesigma", "/%73copesigma")])("accepts identical destinations with distinct credentials: %s", value => {
    expect(databaseConnectionsMatch(app, value)).toBe(true);
  });
  it.each([purge.replace("app-host", "other-host"), purge.replace("app-host", "app-host:5433"), purge.replace("scopesigma", "another"), purge.replace("scopesigma", "ScopeSigma"), "malformed", "postgresql://purge:secret@app-host", "http://purge:secret@app-host/scopesigma", `${purge}#ignored`])("rejects different or ambiguous destinations: %s", value => {
    expect(databaseConnectionsMatch(app, value)).toBe(false);
  });
  it.each(["host=other", "hostaddr=127.0.0.2", "future_option=redirect"])("rejects unilateral connection option %s and accepts it only when identical", option => {
    expect(databaseConnectionsMatch(app, `${purge}?${option}`)).toBe(false);
    expect(databaseConnectionsMatch(`${app}?${option}`, `${purge}?${option}`)).toBe(true);
    expect(databaseConnectionsMatch(`${app}?${option}`, `${purge}?${option}different`)).toBe(false);
  });
  it("compares all decoded options independent of key order and rejects duplicate keys", () => {
    expect(databaseConnectionsMatch(`${app}?sslmode=verify-full&options=x%20y`, `${purge}?options=x+y&sslmode=verify-full`)).toBe(true);
    expect(databaseConnectionsMatch(`${app}?host=x&host=y`, `${purge}?host=x&host=y`)).toBe(false);
    expect(databaseConnectionsMatch(undefined, purge)).toBe(false);
  });
  it.each(["", localPurgePassword, localPurgePassword.replace(/^s/, "%73")])("rejects the empty or published password in production: %s", password => {
    expect(purgeConnectionProblem({ DATABASE_URL: app, PURGE_DATABASE_URL: `postgresql://purge:${password}@app-host/scopesigma`, NODE_ENV: "production" })).toBe("PURGE_CONNECTION_DEFAULT_PASSWORD");
  });
  it("also checks the effective query password when identical options are supplied on both URLs", () => {
    const option = `?password=${localPurgePassword}`;
    expect(purgeConnectionProblem({ DATABASE_URL: app + option, PURGE_DATABASE_URL: purge + option, NODE_ENV: "production" })).toBe("PURGE_CONNECTION_DEFAULT_PASSWORD");
  });
  it("accepts private production credentials and local defaults only outside production", () => {
    expect(purgeConnectionProblem({ DATABASE_URL: app, PURGE_DATABASE_URL: purge, NODE_ENV: "production" })).toBeUndefined();
    expect(purgeConnectionProblem({ DATABASE_URL: app, PURGE_DATABASE_URL: `postgresql://purge:${localPurgePassword}@app-host/scopesigma`, NODE_ENV: "development" })).toBeUndefined();
  });
});
