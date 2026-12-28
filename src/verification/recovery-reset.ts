export interface RecoveryDatabase {
  name: string;
  isTemplate: boolean;
}

// Source names from database-recovery, pre-0012-recovery and purge-password tests.
// Drop only exact suite-owned names, even on the dedicated source.
const sourcePattern = /^scopesigma_(?:recovery_proof|pre12|pre13|pre14|password_proof)_[0-9a-f]{32}$/;
// database-recovery/pre-0012-recovery: bare restore, fail, warn; purge-password:
// password (preflight refusals), allowed; admin-grants: grants. restoreBackup
// creates only its requested target, with no staging/intermediate databases.
const targetPattern = /^scopesigma_restore_(?:(?:fail|warn|password|allowed|grants)_)?[0-9a-f]{32}$/;

export function recoveryDatabasesToReset(side: "source" | "target", databases: readonly RecoveryDatabase[]): string[] {
  // Only the stock templates are exempt on the target; a custom template is foreign (never dropped).
  const stock = ({ name, isTemplate }: RecoveryDatabase) => isTemplate && (name === "template0" || name === "template1");
  if (side === "target" && databases.some(database => database.isTemplate && !stock(database))) {
    throw new Error("Recovery target does not look like the disposable gate cluster; refusing the entire reset before dropping any database.");
  }
  const candidates = databases.filter(({ name, isTemplate }) => !isTemplate && name !== "postgres");
  const pattern = side === "target" ? targetPattern : sourcePattern;
  const owned = ({ name }: RecoveryDatabase) => name === name.trim() && pattern.test(name);
  if (side === "target" && candidates.some(database => !owned(database))) {
    throw new Error("Recovery target does not look like the disposable gate cluster; refusing the entire reset before dropping any database.");
  }
  return candidates.filter(owned).map(({ name }) => name);
}
