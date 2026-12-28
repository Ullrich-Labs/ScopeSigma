import { VerboseSwitch } from "./verbose";
import { DiagnosticLogger } from "./logger";
import { DiagnosticPruning } from "./pruning";
// Dynamic access avoids a logger/database import cycle. No database operation runs
// until the asynchronous flush, and no operation joins a project transaction.
const shared = globalThis as typeof globalThis & { scopeSigmaVerbose?: VerboseSwitch; scopeSigmaDiagnostics?: DiagnosticLogger; scopeSigmaDiagnosticPruning?: DiagnosticPruning };
export const pruning = shared.scopeSigmaDiagnosticPruning ??= new DiagnosticPruning(async () => {
  const { getDiagnosticMaintenancePool } = await import("./store");
  await getDiagnosticMaintenancePool().query("select public.diagnostic_events_prune()");
});
export const diagnostics = shared.scopeSigmaDiagnostics ??= new DiagnosticLogger({
  verbose: () => verbose.isOn(),
  stdout: line => { process.stdout.write(`${line}\n`); },
  write: async rows => {
    const { getDiagnosticPool } = await import("./store");
    const columns = Object.keys(rows[0]!) as (keyof typeof rows[number])[];
    const values: unknown[] = [];
    const placeholders = rows.map(row => `(${columns.map(key => { values.push(row[key]); return `$${values.length}`; }).join(",")})`).join(",");
    const result = await getDiagnosticPool().query(`insert into public.diagnostic_events (${columns.join(",")}) values ${placeholders} on conflict (id) do nothing`, values);
    pruning.inserted(result.rowCount ?? 0);
  },
});
export const prune = () => pruning.prune();

export const verbose = shared.scopeSigmaVerbose ??= new VerboseSwitch(input => diagnostics.info(input));

export function recordActivationDeferred(projectId?: string) {
  diagnostics.warn({ action: "auth.access_activation", outcome: "failed",
    error: { name: "ApplicationError", code: "ACCESS_ACTIVATION_DEFERRED" }, subject_project_id: projectId });
}
