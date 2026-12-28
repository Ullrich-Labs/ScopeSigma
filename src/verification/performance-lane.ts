import { posix, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { z } from "zod";
import { f19ConcurrencySchema } from "./gate-concurrency";
import type { performanceLaneDecisionSchema } from "./gate-evidence";
import { performanceLaneManifest, type PerformanceLaneConfig } from "./performance-lane-config.mjs";
import { f19VitestConfigs, findF19BudgetFiles } from "./gate-lanes";
import { referenceClosure, valueReferences } from "./gate-slow-list";
import { globToRegExp, type GateTier } from "./gate-tier";

export { loadPerformanceLaneConfig, type PerformanceLaneConfig } from "./performance-lane-config.mjs";

export type PerformanceLaneDecision = z.infer<typeof performanceLaneDecisionSchema>;
export const performanceLaneExecutionSchema = f19ConcurrencySchema.extend({
  files: z.array(z.object({ file: z.string(), durationMs: z.number().nonnegative() })).optional(),
});
export type PerformanceLaneExecution = z.infer<typeof performanceLaneExecutionSchema>;

const vitestReportSchema = z.object({ testResults: z.array(z.object({
  name: z.string(), startTime: z.number(), endTime: z.number(), status: z.enum(["passed", "failed"]),
  assertionResults: z.array(z.object({ status: z.string() })),
})) });

export function performanceCoverage(report: unknown, expectedFiles: readonly string[], root: string) {
  const { testResults } = vitestReportSchema.parse(report);
  // Vitest timestamps span the first through last executed test in each file.
  const results = testResults.map(result => ({
    file: relative(root, resolve(root, result.name)).split(sep).join("/"),
    durationMs: Math.round(result.endTime - result.startTime),
    result,
  })).sort((a, b) => a.file.localeCompare(b.file));
  const files = results.map(({ file, durationMs }) => ({ file, durationMs }));
  const missing = new Set(expectedFiles);
  if (files.length !== missing.size || files.some(({ file }) => !missing.delete(file))) {
    return { files, problem: "F-19 file coverage mismatch: expected one result per configured file." };
  }
  for (const { file, result } of results) {
    if (result.assertionResults.some(({ status }) => ["pending", "skipped", "todo", "disabled"].includes(status))) {
      return { files, problem: `F-19 file ${file} has skipped assertions.` };
    }
    if (result.assertionResults.length === 0) {
      return { files, problem: `F-19 file ${file} reported no assertions.` };
    }
    if (result.status !== "passed" || result.assertionResults.some(({ status }) => status !== "passed")) {
      return { files, problem: `F-19 file ${file} did not pass every assertion.` };
    }
  }
  return { files };
}

/**
 * Read literal setup declarations without executing the database-backed Vitest config.
 * Include all projects conservatively, covering serial's inherited and own setup hooks.
 * Nonliteral declarations fail closed so config changes cannot silently hide a setup.
 */
function vitestSetupFiles(path: string, files: ReadonlySet<string>, read: (file: string) => string, problems: string[]): Set<string> {
  const setups = new Set<string>();
  if (!files.has(path)) { problems.push(`${path}: does not exist`); return setups; }
  const source = ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true);
  const unsupported = (context: string) => problems.push(`${path}: ${context} setup discovery requires inline objects/arrays and literal file paths`);
  const inspect = (node: ts.Node | undefined, context: "config" | "test" | "project") => {
    if (!node || !ts.isObjectLiteralExpression(node)) { unsupported(context); return; }
    for (const property of node.properties) {
      // Spreads and computed keys can hide inherited setup hooks. Refuse them at
      // config/test/project boundaries; unrelated options need no interpretation.
      if (ts.isSpreadAssignment(property) || ts.isComputedPropertyName(property.name)) { unsupported(context); continue; }
      const name = ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name) ? property.name.text : undefined;
      const value = ts.isPropertyAssignment(property) ? property.initializer : undefined;
      if (name === "test" && context !== "test") inspect(value, "test");
      if (name === "projects" && context === "test") {
        if (!value || !ts.isArrayLiteralExpression(value)) unsupported("projects");
        else for (const project of value.elements) inspect(project, "project");
      }
      if (context === "test" && (name === "globalSetup" || name === "setupFiles")) {
        if (!value) { unsupported(name); continue; }
        const values = ts.isArrayLiteralExpression(value) ? value.elements : [value];
        for (const entry of values) {
          if (!ts.isStringLiteralLike(entry)) unsupported(name);
          else setups.add(posix.normalize(entry.text));
        }
      }
    }
  };
  const exported = source.statements.find(ts.isExportAssignment)?.expression;
  inspect(exported && ts.isCallExpression(exported) ? exported.arguments[0] : exported, "config");
  return setups;
}

const requiredProductTriggers = [
  "src/db/**", "drizzle/**",
  "src/application/project-import-service.ts", "src/application/project-refresh-service.ts",
];

// D-181 defers changes to other product code to the next forced or release run.
// Walk the entire graph so a product module cannot hide a fixture or tooling
// dependency. Test files and fixtures in product directories still trigger F-19.
function isDeferredProductDependency(file: string): boolean {
  return /^src\/(application|config|contracts|domain|shared)\//.test(file)
    && !/(?:\.test\.|\/fixtures(?:\/|\.))/.test(file);
}

/** Config guard: cover selected product paths, lane files, fixtures and setup. */
export function performanceLaneProblems(config: PerformanceLaneConfig, files: ReadonlySet<string>, read: (file: string) => string): string[] {
  const problems: string[] = [];
  const discovered = findF19BudgetFiles([...files].filter(path => path.startsWith("src/") && path.endsWith(".test.ts")).map(path => ({ path, source: read(path) })));
  if (!config.files.length) problems.push("no performance files listed");
  for (const file of discovered) if (!config.files.includes(file)) problems.push(`${file}: budget importer missing from performance lane`);
  const triggers = config.triggers.map(globToRegExp);
  const covered = (file: string) => triggers.some(regex => regex.test(file));
  for (const file of new Set(config.files)) {
    if (!files.has(file)) { problems.push(`${file}: does not exist`); continue; }
    if (!discovered.includes(file)) { problems.push(`${file}: does not import tests/f19-budgets.ts`); continue; }
    const closure = referenceClosure(file, files, read, (from, specifier) => problems.push(`${from}: cannot resolve ${specifier}`));
    for (const dependency of closure) {
      if (!isDeferredProductDependency(dependency) && !covered(dependency)) {
        problems.push(`${file}: references ${dependency}, not covered by performance triggers`);
      }
    }
  }
  const configs = new Set<string>(Object.values(f19VitestConfigs));
  const setupFiles = [...configs].flatMap(path => [...vitestSetupFiles(path, files, read, problems)]);
  for (const setup of new Set([...configs, ...setupFiles])) {
    if (!files.has(setup)) { problems.push(`${setup}: setup file does not exist`); continue; }
    // Config dependencies are executable imports, not paths named as scheduling
    // or tooling data. Imported JSON remains a dependency, without traversing its
    // entries. Setup hooks below retain the broader literal-path closure.
    const readDependency = configs.has(setup)
      ? (file: string) => valueReferences(read(file)).map(specifier => `import "${specifier}";`).join("\n")
      : read;
    const closure = referenceClosure(setup, files, readDependency, (from, specifier) => problems.push(`${from}: cannot resolve ${specifier}`));
    for (const dependency of closure) if (!covered(dependency)) problems.push(`${setup}: references ${dependency}, not covered by performance triggers`);
  }
  // Directory triggers cover future files, including SQL read by the migrator.
  for (const trigger of requiredProductTriggers) {
    if (!config.triggers.includes(trigger)) problems.push(`${trigger}: required performance trigger is missing`);
  }
  if (new Set(config.files).size !== config.files.length) problems.push("performance files listed more than once");
  for (const file of [
    `config/${performanceLaneManifest}`, "config/gate/gate-map.json", "tests/f19-budgets.ts", ...config.files, ...configs,
    "src/verification/gate-evidence.json", "src/verification/gate-evidence.ts", "src/verification/gate-lanes.ts",
    "src/verification/performance-lane.ts", "src/verification/performance-lane-config.mjs", "src/verification/gate-tier.ts", "src/verification/gate-slow-list.ts",
    "scripts/dev/verify.ts", "scripts/dev/verify-tiered.ts", "scripts/gate.sh", "config/unit-test-groups.json", "tests/vitest-global-setup.ts", "package.json", "pnpm-lock.yaml",
  ])
    if (!covered(file)) problems.push(`${file}: lane definition not covered by performance triggers`);
  return problems;
}


/** The full gate can force F-19; change runs it when a path matches its triggers. */
export function selectPerformanceLane(tier: GateTier | "fast", paths: readonly string[], config: PerformanceLaneConfig, options: { forceFull?: boolean; releaseTag?: string } = {}): PerformanceLaneDecision {
  if (tier !== "full" && tier !== "change") return { runs: false, reason: `${tier} tier excludes the performance lane` };
  if (tier === "full" && options.forceFull) return { runs: true, reason: "forced by --full" };
  if (tier === "full" && options.releaseTag && /^v[0-9]/.test(options.releaseTag)) return { runs: true, reason: `release tag ${options.releaseTag}` };
  const changedPaths = paths.map(path => path.trim()).filter(Boolean);
  if (!changedPaths.length) return { runs: false, reason: "no changed paths. Use --full to run the performance lane" };
  for (const path of changedPaths) {
    const trigger = config.triggers.find(pattern => globToRegExp(pattern).test(path));
    if (trigger) return { runs: true, reason: `${path} matches ${trigger}` };
  }
  return { runs: false, reason: "no changed path matches a performance-lane trigger" };
}
