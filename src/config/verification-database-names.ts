export function browserCloneDatabaseName(template: string, group: string): string {
  return `${template}_${group.replaceAll("-", "_")}`;
}

/** ASCII verification clone names fit PostgreSQL's 63-byte identifier limit. */
export function isBrowserDatabaseClone(template: string, target: string): boolean {
  return /^scopesigma_[a-z0-9_]+_e2e$/.test(template) && /^[a-z0-9_]+$/.test(target)
    && target.startsWith(`${template}_`) && target.length <= 63;
}

export function unitCloneDatabaseNames(base: string) {
  const workerPrefix = `${base}_w`;
  return {
    template: `${base}_tpl`,
    workerPrefix,
    isWorker: (name: string) => name.startsWith(workerPrefix) && /^[1-9][0-9]{0,8}$/.test(name.slice(workerPrefix.length)),
  };
}
