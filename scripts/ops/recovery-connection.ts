import { readFileSync } from "node:fs";
import type { ClientConfig } from "pg";
import { parseIntoClientConfig } from "pg-connection-string";

const recoveryToolUrlParameters = {
  sslmode: "PGSSLMODE",
  sslrootcert: "PGSSLROOTCERT",
  sslcert: "PGSSLCERT",
  sslkey: "PGSSLKEY",
  sslnegotiation: "PGSSLNEGOTIATION",
  options: "PGOPTIONS",
};

const recoveryUrlParameters = new Set([
  ...Object.keys(recoveryToolUrlParameters),
  "application_name",
  "statement_timeout",
  "lock_timeout",
  "idle_in_transaction_session_timeout",
  "query_timeout",
]);

const recoverySslModes = new Set(["disable", "allow", "prefer", "require", "verify-ca", "verify-full"]);

export function getDatabaseName(connection: string | URL): string {
  const url = typeof connection === "string" ? new URL(connection) : connection;
  const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (!database) throw new Error("The connection string must include a database name.");
  return database;
}

export function recoveryConnection(value: string): URL {
  // WHATWG rejects malformed ports and ports above 65535. Zero is valid URL
  // syntax, but node-postgres treats numeric zero as a missing configuration.
  const url = URL.parse(value);
  if (!url) throw new Error("Recovery requires a valid PostgreSQL URL.");
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || !url.username || !getDatabaseName(url)) {
    throw new Error("Recovery requires a PostgreSQL URL containing a host, role and database.");
  }
  if (url.port === "0") throw new Error("Recovery URL port must be between 1 and 65535.");

  const seen = new Set<string>();
  for (const key of url.searchParams.keys()) {
    if (key === "ssl") throw new Error('Unsupported recovery URL parameter "ssl"; use sslmode.');
    if (!recoveryUrlParameters.has(key)) throw new Error(`Unsupported recovery URL parameter ${JSON.stringify(key)}.`);
    if (seen.has(key)) throw new Error(`Repeated recovery URL parameter ${JSON.stringify(key)}.`);
    seen.add(key);
  }
  const sslmode = url.searchParams.get("sslmode");
  if (sslmode !== null) {
    // WHATWG URL parsing strips literal tabs, newlines and trailing spaces.
    const [rawUrl = ""] = value.split("#", 1);
    const rawMode = new URLSearchParams(rawUrl.slice(rawUrl.indexOf("?") + 1)).get("sslmode");
    if (!recoverySslModes.has(sslmode) || rawMode !== sslmode) {
      throw new Error('Unsupported recovery URL value for "sslmode".');
    }
  }
  const sslrootcert = url.searchParams.get("sslrootcert");
  if (sslrootcert === "system") {
    throw new Error("Recovery URL does not support sslrootcert=system; specify a CA file path.");
  }
  if ((sslmode === "verify-ca" || sslmode === "verify-full") && !sslrootcert) {
    throw new Error("Recovery URL requires sslrootcert with sslmode=verify-ca or verify-full.");
  }
  return url;
}

export function recoveryToolConnectionEnvironment(connection: string): Record<string, string> {
  const url = recoveryConnection(connection);
  readRecoveryCertificates(url);
  const settings: Record<string, string> = {
    PGDATABASE: getDatabaseName(url),
    PGHOST: url.hostname.replace(/^\[(.+)\]$/, "$1"),
    PGPORT: url.port || "5432",
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGCONNECT_TIMEOUT: "10",
  };
  for (const [parameter, name] of Object.entries(recoveryToolUrlParameters)) {
    const value = url.searchParams.get(parameter);
    if (value !== null) settings[name] = value;
  }
  return settings;
}

const recoveryCertificateFiles = {
  sslcert: "cert",
  sslkey: "key",
  sslrootcert: "ca",
} as const;

function readRecoveryCertificates(url: URL) {
  const certificates: { cert?: string; key?: string; ca?: string } = {};
  for (const [key, property] of Object.entries(recoveryCertificateFiles)) {
    const path = url.searchParams.get(key);
    if (!path) continue;
    let material: string;
    try {
      material = readFileSync(path, "utf8");
    } catch {
      throw new Error(`Cannot read recovery URL certificate file for "${key}".`);
    }
    if (!material || (property === "ca" && !material.trim())) {
      throw new Error(`Recovery URL certificate file for "${key}" is empty.`);
    }
    certificates[property] = material;
  }
  return certificates;
}

export function recoveryClientConfig(
  connection: string,
  applicationName = "scopesigma-recovery",
  connectionTimeoutMillis = 10_000,
) {
  const url = recoveryConnection(connection);
  // Read certificate files here so parser errors cannot expose their paths.
  // Let node-postgres parse the remaining TLS settings.
  const certificates = readRecoveryCertificates(url);
  const sslmode = url.searchParams.get("sslmode");
  for (const parameter of Object.keys(recoveryCertificateFiles)) url.searchParams.delete(parameter);
  const { ssl, sslnegotiation, options, application_name, statement_timeout,
    lock_timeout, idle_in_transaction_session_timeout, query_timeout } = parseIntoClientConfig(url.href);
  const enforceVerification = sslmode === "verify-ca" || sslmode === "verify-full";
  const tls = ssl === false || !Object.keys(certificates).length
    ? ssl
    : {
      ...(typeof ssl === "object" ? ssl : {}),
      ...certificates,
      ...(enforceVerification && { rejectUnauthorized: true }),
    };
  return {
    host: decodeURIComponent(url.hostname.replace(/^\[(.+)\]$/, "$1")),
    port: Number(url.port || "5432"),
    database: getDatabaseName(url),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password) || (() => {
      // Allows passwordless server authentication while bypassing PGPASSWORD and pgpass.
      throw new Error("A password is required in the recovery URL for this server.");
    }),
    ssl: tls ?? false,
    sslnegotiation: sslnegotiation || "postgres",
    // pg treats an empty string as absent. A space carries zero startup options.
    options: options || " ",
    client_encoding: "UTF8",
    replication: "false",
    binary: false,
    application_name: application_name || applicationName,
    statement_timeout,
    lock_timeout,
    idle_in_transaction_session_timeout,
    query_timeout,
    connectionTimeoutMillis,
  } satisfies ClientConfig & { replication: string; binary: boolean };
}
