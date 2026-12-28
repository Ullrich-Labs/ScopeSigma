import { describe, expect, it } from "vitest";
import { Client } from "pg";
import { validateVerificationDatabaseUrl } from "./verification-database-url";

const variable = "TEST_DATABASE_URL";
const loopback = "127.0.0.2:5434";
const connection = (endpoint: string, database = "verification") => `postgresql://fixture:secret@${endpoint}/${database}`;
const validate = (value: string, endpoint = loopback, database?: string) =>
  validateVerificationDatabaseUrl({ [variable]: value }, variable, endpoint, database);

describe("verification database URLs", () => {
  it("preserves the Compose URL with either form of the expectation", () => {
    const value = connection("postgres:5432", "test%5Fclone");
    expect(validate(value, "postgres").url.href).toBe(value);
    expect(validate(value, "postgres:5432").databaseName).toBe("test_clone");
  });

  it.each([loopback, "[::1]:65535"])(
    "accepts the exact independently configured endpoint %s",
    endpoint => {
      const value = `postgres://fixture:p%40ss%3Aword@${endpoint}/postgres`;
      const { url, databaseName } = validate(value, endpoint, "postgres");
      expect(url.href).toBe(value);
      expect(url.password).toBe("p%40ss%3Aword");
      expect(databaseName).toBe("postgres");
      const client = new Client({ connectionString: url.href });
      expect(client.host).toBe(endpoint.startsWith("[") ? "::1" : "127.0.0.2");
      expect(client.port).toBe(Number(endpoint.split(":").at(-1)));
      expect(client.database).toBe(databaseName);
    },
  );

  it("keeps scheme matching case-insensitive and Compose service matching case-sensitive", () => {
    expect(validate("POSTGRESQL://fixture:secret@postgres:5432/verification", "postgres").url.protocol).toBe("postgresql:");
    expect(() => validate(connection("Postgres:5432"), "postgres")).toThrow(variable);
    expect(() => validate(connection("Postgres:5432"), "Postgres")).toThrow(variable);
  });

  it.each([
    "127.0.0.2:0", "127.0.0.2:65536", "127.0.0.2:pg", "127.0.0.2:5432", "127.0.0.2:3000",
    "127.0.0.255:5434", "127.0.1.2:5434", "::1:5434", "[::ffff:127.0.0.2]:5434",
    "localhost:5434", "live-postgres:5432",
  ])("rejects %s even if the caller and URL agree", endpoint => {
    expect(() => validate(connection(endpoint), endpoint)).toThrow(variable);
  });

  it.each([
    [connection("127.0.0.3:5434"), loopback],
    [connection("127.0.0.2:5435"), loopback],
    [connection("127.0.0.2:05434"), loopback],
    [connection("[0:0:0:0:0:0:0:1]:5435"), "[::1]:5435"],
    [connection(loopback), "postgres"],
  ])("rejects a URL whose endpoint differs from the caller's", (value, endpoint) => {
    expect(() => validate(value, endpoint)).toThrow(variable);
  });

  it.each([
    `postgresql://fixture:%FF@${loopback}/verification`,
    `postgresql://fixture:one@two@${loopback}/verification`,
    `postgresql://fixture:one\\two@${loopback}/verification`,
    `postgresql://fixture:one%00two@${loopback}/verification`,
    `postgresql://fixture:one\0two@${loopback}/verification`,
    `POSTGRESQL://fixture:secret@${loopback}/verification`,
    `postgresql://fixture:${loopback}@example.test:5434/verification`,
    connection(loopback, "nested/../verification"),
    connection(loopback, "verification\0suffix"),
    `${connection(loopback)}?host=example.test`,
    connection(loopback, "scope%73igma"),
  ])("rejects invalid URLs without exposing their contents (%#)", value => {
    expect(() => validate(value)).toThrow(
      `Verification requires ${variable} on ${loopback} with credentials and no connection overrides.`,
    );
  });

  it("requires PGHOST to be unset even for native endpoints", () => {
    expect(() => validateVerificationDatabaseUrl({
      [variable]: connection(loopback), PGHOST: "",
    }, variable, loopback)).toThrow("PGHOST to be unset");
  });
});
