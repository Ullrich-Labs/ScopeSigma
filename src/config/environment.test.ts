import { describe, expect, it } from "vitest";

import { readDatabaseEnvironment, readEnvironment } from "./environment";

const local = { SCOPESIGMA_SIGN_IN: "unprotected-local" };
describe("readEnvironment", () => {
  it("provides development defaults", () => {
    const environment = readEnvironment(local);

    expect(environment).toMatchObject({
      NODE_ENV: "development",
    });
    expect(environment.DATABASE_URL).toBeUndefined();
  });

  it("rejects non-PostgreSQL database URLs without echoing secrets", () => {
    expect(() =>
      readEnvironment({ DATABASE_URL: "https://user:very-secret@example.test/database" }),
    ).toThrow("must use the postgres:// or postgresql:// scheme");

    try {
      readEnvironment({ DATABASE_URL: "https://user:very-secret@example.test/database" });
    } catch (error) {
      expect(String(error)).not.toContain("very-secret");
    }
  });
});

it("validates the exact host list consistently without echoing configuration", () => {
  expect(readEnvironment({ ...local, SCOPESIGMA_ALLOWED_HOSTS: "localhost,app" }).SCOPESIGMA_ALLOWED_HOSTS).toBe("localhost,app");
  for (const value of ["", "*", "https://user:secret@host", "localhost:3000"]) {
    expect(() => readEnvironment({ ...local, SCOPESIGMA_ALLOWED_HOSTS: value })).toThrow("Invalid SCOPESIGMA_ALLOWED_HOSTS configuration.");
    try { readEnvironment({ ...local, SCOPESIGMA_ALLOWED_HOSTS: value }); }
    catch (error) { expect(String(error)).not.toContain("secret"); }
  }
});

describe("readDatabaseEnvironment", () => {
  it("requires a connection string for database commands", () => {
    expect(() => readDatabaseEnvironment({})).toThrow("DATABASE_URL");
  });
});

it("ignores old product environment variables without aliases", () => {
  const result = readEnvironment({ ...local, SCOPEDELTA_ALLOWED_HOSTS: "*" });
  expect(result.SCOPESIGMA_ALLOWED_HOSTS).toBeUndefined();
  expect(result).not.toHaveProperty("SCOPEDELTA_ALLOWED_HOSTS");
});
