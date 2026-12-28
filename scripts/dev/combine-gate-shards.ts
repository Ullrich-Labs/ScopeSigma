import { readFile, writeFile } from "node:fs/promises";
import { combineShards } from "@/verification/gate-shards";
import { resourceExitCode } from "./gate-resources.mjs";
import type { GateLane } from "@/verification/gate-lanes";
import { loadPerformanceLaneConfig } from "@/verification/performance-lane";
const read = async (path: string): Promise<unknown> => { try { return JSON.parse(await readFile(`/evidence/${path}`, "utf8")); } catch { return null; } };
type Worker = { exitCode: number; workerExitCode: number | null; host: string };
type Verification = { command: string; status: "PASS" | "FAIL"; exitCode: number; forced: boolean };
const transport = await read("transport.json") as { plan: Record<string, GateLane[]>; sourceTree: string } & Record<"primary" | "remote", Worker>;
const head = process.env.SOURCE_REVISION!;
const verification: Record<string, Verification | null> = {};
const shardFailures: boolean[] = [];
const downscales: string[] = [];
const primary = await read("shards/primary/gate-run.json") as Record<string, unknown> | null;
const values: Record<string, unknown> = {};
for (const name of Object.keys(transport.plan)) {
  const shard = await read(`shards/${name}/shard.json`);
  const gateRun = await read(`shards/${name}/gate-run.json`) as {
    schema?: string; tier?: string; head?: string; sourceRevision?: string; sourceDirty?: string;
    result?: string; error?: string; downscaled?: string; forced?: boolean;
    commands?: { command: string; status: string; exitCode: number | null }[];
  } | null;
  const { exitCode, workerExitCode } = transport[name as "primary" | "remote"];
  const command = Array.isArray(gateRun?.commands) && gateRun.commands.length === 1 ? gateRun.commands[0] : undefined;
  const outcome = workerExitCode === 0 ? "PASS" : "FAIL";
  // Only a worker exit with matching command evidence can confirm verification.
  // SSH/extraction failures and missing command records leave the outcome unknown.
  verification[name] = gateRun?.schema === "scopesigma-gate-run/1" && gateRun.tier === "full" &&
    gateRun.head === head && gateRun.sourceRevision === head && gateRun.sourceDirty === "false" &&
    gateRun.result === outcome && command?.command === "pnpm verify" && command.status === outcome &&
    typeof workerExitCode === "number" && Number.isInteger(workerExitCode) &&
    workerExitCode >= 0 && workerExitCode <= 255 && command.exitCode === workerExitCode
    ? { command: command.command, status: outcome, exitCode: workerExitCode, forced: gateRun.forced === true }
    : null;
  if (exitCode !== 0) shardFailures.push(Boolean(workerExitCode === resourceExitCode &&
    gateRun && gateRun.head === process.env.SOURCE_REVISION && gateRun.result === "RUNNER_ERROR" &&
    gateRun.error?.startsWith("RUNNER_ERROR: resource")));
  if (exitCode === 0 && gateRun?.downscaled) downscales.push(gateRun.downscaled);
  const value = shard && typeof shard === "object" ? { ...shard, gateRun } : null;
  values[name] = exitCode === 0 ? value : null;
}
const { files: f19Files } = loadPerformanceLaneConfig();
const combined = combineShards(transport.plan, values, head, transport.sourceTree, f19Files);
const shards = Object.keys(transport.plan).map(name => {
  const raw = values[name] as { sourceTree?: string; record?: { sourceRevision?: string; startedAt?: string; generatedAt?: string } } | null;
  return { name, lanes: transport.plan[name], host: transport[name as "primary" | "remote"].host, sourceRevision: raw?.record?.sourceRevision ?? null, sourceTree: raw?.sourceTree ?? null, ...combined.shards[name], verification: verification[name], evidence: `shards/${name}`, startedAt: raw?.record?.startedAt ?? null, finishedAt: raw?.record?.generatedAt ?? null, durationSeconds: raw?.record?.startedAt && raw.record.generatedAt ? (Date.parse(raw.record.generatedAt) - Date.parse(raw.record.startedAt)) / 1000 : null };
});
const resourceError = shardFailures.length > 0 && shardFailures.every(Boolean) &&
  Object.values(combined.shards).filter(shard => shard.result !== "PASS").length === shardFailures.length;
const result = resourceError ? "RUNNER_ERROR" : combined.result;
await writeFile("/evidence/verification-run.json", JSON.stringify(combined.record, null, 2) + "\n");
await writeFile("/evidence/gate-run.json", JSON.stringify({ ...primary, schema: "scopesigma-gate-run/1", tier: "full", head, sourceRevision: head, sourceTree: transport.sourceTree, sourceDirty: "false", result,
  forced: primary?.forced === true || Object.values(verification).some(outcome => outcome?.forced),
  error: resourceError ? "RUNNER_ERROR: resource (shard)" : undefined,
  downscaled: result === "PASS" && downscales.length ? downscales.join(", ") : undefined, startedAt: combined.record.startedAt, generatedAt: combined.record.generatedAt, performanceLane: combined.record.performanceLane, hostOnlySkips: combined.record.hostOnlySkips ?? [], fullGateRecord: "verification-run.json", errors: combined.errors, shards, commands: result === "PASS" ? [{ command: "pnpm verify", argv: ["pnpm", "verify"], status: "PASS", exitCode: 0, startedAt: combined.record.startedAt, finishedAt: combined.record.generatedAt }] : [] }, null, 2) + "\n");
console.log(`Combined gate: ${result}`, combined.errors);
process.exitCode = result === "PASS" ? 0 : resourceError ? resourceExitCode : 1;
