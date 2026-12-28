import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createSyntheticDataset } from "@/domain/fixtures/synthetic-project";
import { evaluateM3Evidence } from "@/verification/m3-evidence";
import { evaluateCommandEvidence } from "@/verification/command-evidence";
import { loadPerformanceLaneConfig } from "@/verification/performance-lane";

const outputDirectory = path.resolve("reports/m3");
let commands: { generatedAt: string; sourceRevision: string; sourceDirty: string; commands: Array<{ command: string; status: string; exitCode: number | null }> } | null = null;
async function optionalJson(filename: string) {
  try { return JSON.parse(await readFile(filename, "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}
commands = await optionalJson("reports/m3/verification-run.json");
const sanitized = createSyntheticDataset();
const currentResult = evaluateM3Evidence(null);
const sanitizedResult = evaluateM3Evidence(sanitized);
const gateRecord = await optionalJson("reports/m3/gate-run.json");
const { files: f19Files } = loadPerformanceLaneConfig();
const automatedResult = evaluateCommandEvidence(commands, process.env.SOURCE_REVISION ?? "UNRECORDED", { gateRecord, f19Files });
const userApproval = await optionalJson("reports/m3/user-acceptance.json");
const acceptanceStatus = userApproval?.status === "ACCEPTED"
  && userApproval.evidenceSourceRevision === commands?.sourceRevision && automatedResult === "PASS"
  ? "ACCEPTED" : "PENDING_USER_ACCEPTANCE";
const acceptance = {
  milestone: "M3",
  generatedAt: new Date().toISOString(),
  sourceRevision: process.env.SOURCE_REVISION ?? "UNRECORDED",
  sourceDirty: process.env.SOURCE_DIRTY ?? "UNKNOWN",
  numericalParity: currentResult.numericalParity,
  hierarchy: currentResult.hierarchy,
  automatedChecks: automatedResult,
  acceptance: acceptanceStatus,
  userApproval,
  originalSourceValidation: "PENDING_REFERENCE",
  workbookImport: "RETIRED_D167",
  currentSource: null,
  sanitizedFixture: { summary: sanitized.summary, evidenceResult: sanitizedResult },
  commandEvidence: commands,
};
await mkdir(outputDirectory, { recursive: true });
await writeFile(path.join(outputDirectory, "m3-acceptance-summary.json"), JSON.stringify(acceptance, null, 2) + "\n");
await writeFile(path.join(outputDirectory, "sanitized-parity-report.json"), JSON.stringify(sanitized, null, 2) + "\n");
await writeFile(path.join(outputDirectory, "sanitized-parity-report.md"), [
  "# M3 sanitized fixture evidence", "",
  "Numerical result: " + sanitizedResult.numericalParity + ". Placement fixture: " + sanitizedResult.hierarchy + ".",
  "Synthetic totals: 321.500000 expected, 340.531250 quoted.",
  "15 source rows, 12 estimates, 3 source groups, 20 phases. Two populated branches and one empty group.",
  "Machine and literal MVP markers are revision-owned associations.",
  "The non-owner application-role integration test proves atomic synthetic seeding and a baseline with 16 scopes, 12 estimates, and 20 phases.",
  "Integration execution evidence: " + automatedResult + ". See verification-run.json for actual command outcomes.", "",
].join("\n"));
const rows = [
  "# M3 calculator and synthetic parity acceptance evidence", "",
  "Generated: " + acceptance.generatedAt + ". Source revision: " + acceptance.sourceRevision + "; dirty: " + acceptance.sourceDirty + ".", "",
  "| Evidence | Result |",
  "|---|---|",
  "| Current-source inputs, components, work packages, phases, and project totals | " + currentResult.numericalParity + " |",
  "| Current-source hierarchy placement | " + currentResult.hierarchy + " |",
  "| Sanitized numerical and explicit branch fixture | " + sanitizedResult.numericalParity + " |",
  "| Recorded automated checks | " + automatedResult + " |",
  "| M3 human acceptance | " + acceptanceStatus + " |",
  "| Original non-censored document comparison | PENDING_REFERENCE |", "",
];
rows.push("Workbook import retired by ADR-089 (D-167). Historical M3 acceptance remains historical.", "");
rows.push(...currentResult.reasons.map(reason => "- NOT_RUN: " + reason), "",
  "The saved command manifest records actual start/end times and outcomes. Missing or failed evidence never becomes Exact. A dirty or unrecorded source identity is shown explicitly.",
  "The command manifest must include pnpm test:recovery: synthetic separate-instance restore evidence, not a live recovery or pilot approval. Historical manifests without this step do not satisfy the current automated gate.",
  "The shell browser checks cover 1440×900 and 1280×720. M3 acceptance alone does not establish Scope, Calculation Review, editing, delta or pilot usability.",
  "M3 was accepted on 2026-09-30 under ADR-024. The supplied censored workbook is context; its placement proposal is not a prerequisite for M4A. Original-source comparison remains pending and no real source import is implied.", "");
await writeFile(path.join(outputDirectory, "M3_ACCEPTANCE_REPORT.md"), rows.join("\n"));
process.stdout.write(JSON.stringify({ outputDirectory, numericalParity: currentResult.numericalParity, hierarchy: currentResult.hierarchy, automatedResult }, null, 2) + "\n");
