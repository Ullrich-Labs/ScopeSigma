/** Runtime admin material must never reach PostgreSQL tools or backup helpers. */
export function childEnvironment(environment: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const result = { ...environment };
  delete result.SCOPESIGMA_ADMIN_PASSWORD_HASH;
  delete result.PURGE_DATABASE_URL;
  return result;
}
/** Recovery tools get their connection settings explicitly from the selected URL. */
export function recoveryToolEnvironment(environment: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const result = childEnvironment(environment);
  for (const name of Object.keys(result)) {
    if (/^pg/i.test(name)) delete result[name];
  }
  return result;
}
