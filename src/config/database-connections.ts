export type PurgeConnectionProblem = "PURGE_CONNECTION_MISSING" | "PURGE_CONNECTION_MISMATCH" | "PURGE_CONNECTION_DEFAULT_PASSWORD";
export const localPurgePassword = "scopesigma_purge_local_only";

/** Parse without a driver: invalid configuration errors must never retain a URL. */
export function databaseConnection(value: string) {
  try {
    const url = new URL(value);
    if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || url.hash || /\s/.test(value)) return undefined;
    const host = decodeURIComponent(url.hostname).toLowerCase(), database = decodeURI(url.pathname.slice(1));
    if (!database || /[\/\\]/.test(host)) return undefined;
    // Compare every option, including unknown/future driver and libpq options.
    // Reject duplicates rather than depending on different parsers' precedence.
    const options = [...url.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b));
    if (new Set(options.map(([key]) => key)).size !== options.length) return undefined;
    return { host, port: url.port || "5432", database, options: JSON.stringify(options),
      role: url.searchParams.get("user") || decodeURIComponent(url.username),
      password: url.searchParams.get("password") || decodeURIComponent(url.password) };
  } catch { return undefined; }
}

export function databaseConnectionsMatch(applicationUrl: string | undefined, purgeUrl: string | undefined): boolean {
  const application = applicationUrl && databaseConnection(applicationUrl), purge = purgeUrl && databaseConnection(purgeUrl);
  return !!application && !!purge && application.host === purge.host && application.port === purge.port
    && application.database === purge.database && application.options === purge.options;
}

export function purgeConnectionProblem(environment: Record<string, string | undefined>): PurgeConnectionProblem | undefined {
  if (!environment.PURGE_DATABASE_URL?.trim()) return "PURGE_CONNECTION_MISSING";
  if (!databaseConnectionsMatch(environment.DATABASE_URL, environment.PURGE_DATABASE_URL)) return "PURGE_CONNECTION_MISMATCH";
  const password = databaseConnection(environment.PURGE_DATABASE_URL)!.password;
  if (environment.NODE_ENV === "production" && (!password || password === localPurgePassword)) return "PURGE_CONNECTION_DEFAULT_PASSWORD";
}
