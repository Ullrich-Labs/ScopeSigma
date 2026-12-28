import { stopDiagnosticPools } from "./store";
import { DiagnosticShutdown } from "./shutdown";
import { diagnostics, pruning } from "./index";
import { DatabaseProbe } from "./probe";
const shared = globalThis as typeof globalThis & { scopeSigmaDiagnosticRuntime?: { serverStartedAt: Date; probe: DatabaseProbe; started: boolean } };
const state = shared.scopeSigmaDiagnosticRuntime ??= { serverStartedAt: new Date(), started: false, probe: new DatabaseProbe(diagnostics, async (includeBaseline) => {
  const { getDiagnosticProbePool } = await import("./store");
  const result = await getDiagnosticProbePool().query<{ started: Date; baseline: Date | null }>(`select pg_postmaster_start_time() as started,
    ${includeBaseline ? "(select detail_time from public.diagnostic_events where action='database.started_observed' order by time desc,id desc limit 1)" : "null::timestamptz"} as baseline`);
  return result.rows[0]!;
}) };
export const serverStartedAt = state.serverStartedAt;
export const probe = state.probe;
const timers: ReturnType<typeof setInterval>[] = [];
let stopped = false;
const shutdown = new DiagnosticShutdown(() => {stopped = true; timers.forEach(clearInterval); pruning.stop(); stopDiagnosticPools();}, () => diagnostics.stop(), async () => {const {closeDiagnosticPools}=await import("./store");await closeDiagnosticPools();});
export const stopDiagnostics = () => shutdown.stop();
export function startDiagnostics() {
  if (state.started || stopped) return; state.started = true;
  (globalThis as typeof globalThis & { scopeSigmaDiagnosticDrain?: () => Promise<void> }).scopeSigmaDiagnosticDrain = stopDiagnostics;
  diagnostics.info({ action: "server.started", detail_label: process.env.SOURCE_REVISION });
  timers.push(setInterval(() => { void diagnostics.flush(); }, 1000).unref());
  timers.push(setInterval(() => { void probe.tick(); }, 30000).unref());
  pruning.start();
  void probe.tick();
  void import("./store").then(({ getDiagnosticMaintenancePool }) => getDiagnosticMaintenancePool().query("select count(*)::int as count from drizzle.__drizzle_migrations"))
    .then(result => diagnostics.info({ action: "server.migrations_observed", detail_count: result.rows[0].count })).catch(() => {});
}
