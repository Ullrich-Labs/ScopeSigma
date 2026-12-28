import { readdirSync, readFileSync, statSync } from "node:fs";
import type { BrowserCase } from "./browser-cases.mjs";
import { sourceRevisionSchema } from "./gate-evidence";
import { gateRuleForPath, globToRegExp, type GateMap } from "./gate-tier";
import { repositoryInputClosure } from "./gate-slow-list";
import { selectPerformanceLane, type PerformanceLaneConfig } from "./performance-lane";
import { unitTestGroup, type GateUnitPlan, type UnitTestGroups } from "./unit-test-groups";

export interface UnitTestTier {
  tier: "core" | "select" | "nightly";
  reason?: string;
  triggers?: readonly string[];
  pinnedCore?: boolean;
  scans?: readonly string[];
}

export interface BrowserTestTier {
  tier: "smoke" | "select" | "nightly";
  reason?: string;
  project?: string;
}

export interface TestTiers {
  evidenceDate?: string;
  /** Current src test paths, including shared serial tests too new for the evidence. */
  unitInventory?: readonly string[];
  unit: Readonly<Record<string, UnitTestTier>>;
  browser: Readonly<Record<string, BrowserTestTier>>;
}

export type ChangeGateInputs = TestTiers & Pick<ChangeGatePlan, "base" | "head"> & {
  performance: PerformanceLaneConfig;
};

export interface ChangeGatePlan {
  base: string;
  head: string;
  unit: GateUnitPlan;
  browser: { smokeTag: "@smoke"; specs: string[]; wholeSpecs: string[]; isolated: string[] };
  reasons: Array<{ suite: string; decision: "RUNS" | "SKIPPED"; reason: string }>;
}

export type ClosureOf = (file: string) => ReadonlySet<string> | {
  files: ReadonlySet<string>;
  unresolved: readonly string[];
};
const UNIT_FILE = /^src\/.*\.test\.ts$/;
const TEST_PATH = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const UNIT_GROUP_GUARD = "src/verification/unit-test-groups.test.ts";
const RECOVERY_FILE = /^tests\/recovery\/.*\.test\.ts$/;

function tierOf(file: string, project: string, tiers: TestTiers): UnitTestTier["tier"] {
  return tiers.unit[file]?.tier ?? (project === "pure" || project === "db-isolated" ? "core" : "select");
}

function pathTrigger(paths: readonly string[], patterns: readonly string[]): string | undefined {
  for (const pattern of patterns) {
    const regex = globToRegExp(pattern);
    const path = paths.find(path => regex.test(path));
    if (path) return `${path} matches ${pattern}`;
  }
}

function fileReason(file: string, paths: readonly string[], tiers: TestTiers, closureOf: ClosureOf): string | undefined {
  if (paths.includes(file)) return "test file changed";
  const candidates = file === UNIT_GROUP_GUARD ? paths.filter(path => !TEST_PATH.test(path)) : paths;
  const entry = tiers.unit[file];
  if (entry?.tier === "nightly") return;
  const scan = pathTrigger(candidates, entry?.scans ?? []);
  if (scan) return `${scan} (repository scan)`;
  const trigger = pathTrigger(candidates, entry?.triggers ?? []);
  if (trigger) return trigger;
  const closure = closureOf(file);
  if ("unresolved" in closure && closure.unresolved[0]) return `unresolved repository reference: ${closure.unresolved[0]}`;
  const files = "unresolved" in closure ? closure.files : closure;
  const dependency = paths.find(path => files.has(path));
  if (dependency) return `${dependency} is a static repository input`;
}

export function selectChangeGate(
  paths: readonly string[], map: GateMap, tiers: ChangeGateInputs, groups: UnitTestGroups, closureOf: ClosureOf,
): ChangeGatePlan {
  const changed = [...new Set(paths.map(path => path.trim()).filter(Boolean))].sort();
  const plan: ChangeGatePlan = {
    base: sourceRevisionSchema.parse(tiers.base),
    head: sourceRevisionSchema.parse(tiers.head),
    unit: { coreExcludes: [], files: [], groups: [], recovery: false, performance: false },
    browser: { smokeTag: "@smoke", specs: [], wholeSpecs: [], isolated: [] },
    reasons: [],
  };
  const record = (suite: string, reason: string | undefined, skip = "no changed path selects it") => {
    plan.reasons.push({ suite, decision: reason ? "RUNS" : "SKIPPED", reason: reason ?? skip });
  };
  record("static", "always-on static checks");
  record("build", "build for browser smoke");
  const inventory = new Set([
    ...Object.keys(tiers.unit), ...(tiers.unitInventory ?? []), ...groups.parallel, ...groups.dbIsolated,
    ...changed.filter(path => UNIT_FILE.test(path)),
  ]);
  const serialGroups = Object.entries(groups.serialGroups ?? {}).sort(([left], [right]) => left.localeCompare(right));
  const groupedFiles = new Set(serialGroups.flatMap(([, group]) => [...group.files]));
  const recovery = pathTrigger(changed, map.recoveryTriggers ?? []);
  const performance = selectPerformanceLane("change", changed, tiers.performance);
  const performanceFiles = new Set(tiers.performance.files);
  const integrity = pathTrigger(changed, map.integrityTriggers ?? []);
  plan.unit.recovery = Boolean(recovery);
  plan.unit.performance = performance.runs;
  record("recovery", recovery);
  record("performance", performance.runs ? performance.reason : undefined, performance.reason);
  for (const [name, group] of serialGroups) {
    const fixture = changed.find(path => Object.hasOwn(group.fixtureRoots ?? {}, path));
    const reason = name === "write-protocol" ? "always-on write protocol"
      : fixture ? `${fixture} is a reviewed fixture input`
      : (name === "integrity-audit" || name === "integrity-audit-guards" ? integrity : undefined)
        ?? group.files.map(file => fileReason(file, changed, tiers, closureOf)).find(Boolean);
    if (reason) plan.unit.groups.push(name);
    record(name, reason);
  }
  for (const file of [...inventory].sort()) {
    if (groupedFiles.has(file) || performanceFiles.has(file) || !UNIT_FILE.test(file)) continue;
    const project = unitTestGroup(file, groups);
    const tier = tierOf(file, project, tiers);
    if (tier === "core") {
      record(file, "always-on unit test");
      continue;
    }
    const reason = fileReason(file, changed, tiers, closureOf);
    if (reason) plan.unit.files.push(file);
    else if (project === "pure" || project === "db-isolated" || project === "serial") plan.unit.coreExcludes.push(file);
    record(file, reason, tier === "nightly" ? "nightly tier" : undefined);
  }
  const mappedSpecs = new Map<string, string>();
  const isolatedProjects = new Map<string, string>();
  const specPattern = globToRegExp(map.specPattern);
  const wholeSpecs = new Set(changed.filter(path => specPattern.test(path)));
  for (const path of changed) {
    const rule = gateRuleForPath(path, map);
    for (const spec of rule?.specs ?? []) mappedSpecs.set(spec, path);
    for (const { spec, project } of rule?.isolatedSpecs ?? []) {
      mappedSpecs.set(spec, path);
      isolatedProjects.set(spec, project);
    }
  }
  const isolated = new Set<string>();
  const smoke = new Set(map.smokeSpecs);
  const browserInventory = new Set([...Object.keys(tiers.browser), ...smoke, ...mappedSpecs.keys(), ...wholeSpecs]);
  for (const spec of [...browserInventory].sort()) {
    const entry = tiers.browser[spec];
    const path = mappedSpecs.get(spec);
    const whole = wholeSpecs.has(spec);
    const mapped = !whole && entry?.tier !== "nightly" && path;
    if (whole) plan.browser.wholeSpecs.push(spec);
    else if (mapped) plan.browser.specs.push(spec);
    const reason = whole ? "changed spec runs whole"
      : mapped ? `${path} maps to this spec`
      : entry?.tier === "smoke" || smoke.has(spec) ? "always-on @smoke tests" : undefined;
    const project = entry?.project ?? isolatedProjects.get(spec);
    if (reason && project && !["chromium", "chromium-long-workflows"].includes(project)) {
      isolated.add(project.replace(/^chromium-/, ""));
    }
    record(spec, reason, entry?.tier === "nightly" ? "nightly tier" : undefined);
  }
  plan.browser.isolated = [...isolated].sort();
  return plan;
}

// Walk the quality image's source so dot-directories and files ignored only by Git
// are visible to test selection.
// Skip dependency stores and checkout/generated state that is outside the source snapshot.
const inventoryExcludes = new Set([
  ".git", ".env", ".next", ".tmp", ".recovery-worker", ".recovery-worker.build.lock", "reports/private", "test-results",
]);

function repositoryInventory() {
  const files = new Set<string>();
  function walk(directory: string) {
    for (const entry of readdirSync(directory || ".", { withFileTypes: true })) {
      const file = directory ? `${directory}/${entry.name}` : entry.name;
      if (entry.name === "node_modules" || inventoryExcludes.has(file)) continue;
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile() || (entry.isSymbolicLink() && statSync(file, { throwIfNoEntry: false })?.isFile())) files.add(file);
    }
  }
  walk("");
  return files;
}

export function planRepositoryChangeGate(paths: readonly string[], map: GateMap, tiers: ChangeGateInputs, groups: UnitTestGroups) {
  const inventory = repositoryInventory();
  // Deleted inputs still match references. Deleted tests cannot be executed.
  const files = new Set([...inventory, ...paths]);
  const read = (file: string) => inventory.has(file) ? readFileSync(file, "utf8") : "";
  const plan = selectChangeGate(paths, map, { ...tiers, unitInventory: [...inventory].filter(file => UNIT_FILE.test(file)) }, groups,
    file => {
      const unresolved = new Set<string>();
      const closure = repositoryInputClosure(file, files, read, missing => unresolved.add(missing));
      for (const dependency of closure) {
        if (dependency !== file && !inventory.has(dependency)) unresolved.add(dependency);
      }
      return { files: closure, unresolved: [...unresolved].sort() };
    });
  plan.unit.files = plan.unit.files.filter(file => inventory.has(file));
  plan.browser.specs = plan.browser.specs.filter(file => inventory.has(file));
  plan.browser.wholeSpecs = plan.browser.wholeSpecs.filter(file => inventory.has(file));
  return { plan, inventory };
}

/** The Playwright report contains only the projects enabled for this run. */
export function resolveMappedBrowserSpecs(plan: ChangeGatePlan, cases: readonly BrowserCase[]): void {
  const tagged = new Set(cases.filter(row => !row.skipped && row.tags.some(tag => tag === "@smoke" || tag === "@core")).map(row => row.file));
  const mapped = new Set(plan.browser.specs);
  const whole = plan.browser.specs.filter(file => !tagged.has(file));
  plan.browser.specs = plan.browser.specs.filter(file => tagged.has(file));
  plan.browser.wholeSpecs = [...plan.browser.wholeSpecs, ...whole].sort();
  for (const row of plan.reasons) {
    if (mapped.has(row.suite)) row.reason += tagged.has(row.suite) ? " (tagged cases only)" : " (runs whole)";
  }
}

// Static inventory guard for repository walks the literal reference closure
// cannot follow. Include common glob imports and git argument arrays.
const DIRECTORY_SCAN = /\b(?:readdir(?:Sync)?|opendir(?:Sync)?|glob(?:Sync)?)\s*\(|\bfrom\s*["'](?:fast-glob|globby|tinyglobby|glob)["']|\bls-files\b/;
// Search whole command words without interpreting control flow. Quoting and
// escaping can build a single shell word from several fragments.
const ENUMERATION_COMMAND = /(?:^|\/)(?:find|bfs|fd|fdfind|tree|ls|ls-files)$/;
const RIPGREP = /(?:^|\/)rg$/;
const GREP = /(?:^|\/)grep$/;
const RECURSIVE_GREP = /^(?:-[a-z]*r[a-z]*|--recursive|--dereference-recursive)$/i;
const GIT = /(?:^|\/)git$/;
const GIT_OPTIONS_WITH_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env"]);
const GIT_TREE_COMMANDS = new Set(["grep", "ls-files", "ls-tree"]);
const GIT_HISTORY_COMMANDS = new Set(["diff", "log", "show"]);
function gitDirectoryScan(args: readonly string[]): boolean {
  let index = 0;
  while (args[index]?.startsWith("-")) index += GIT_OPTIONS_WITH_VALUE.has(args[index]!) ? 2 : 1;
  const command = args[index];
  if (!command) return false;
  if (GIT_TREE_COMMANDS.has(command)) return true;
  const endOfOptions = args.indexOf("--", index + 1);
  const options = args.slice(index + 1, endOfOptions === -1 ? undefined : endOfOptions);
  if (command === "status") return options.some(option =>
    option === "--short" || /^--porcelain(?:=|$)|^-[a-z]*[sz][a-z]*$/i.test(option));
  return GIT_HISTORY_COMMANDS.has(command) && options.some(option => option === "--name-only" || option === "--name-status");
}

function commandDirectoryScan(source: string): boolean {
  const words = source.replace(/\\(.)/g, "$1").replace(/['"]/g, "").split(/[\s;&|()<>!\x60]+/);
  return words.some(word => ENUMERATION_COMMAND.test(word))
    || words.some((word, index) => GIT.test(word) && gitDirectoryScan(words.slice(index + 1)))
    || words.some(word => RIPGREP.test(word))
    || (words.some(word => GREP.test(word)) && words.some(word => RECURSIVE_GREP.test(word)));
}

// Hide literal fragments and parameter expansions before looking for shell
// patterns. A quoted directory can still be followed by an unquoted glob.
const SHELL_LITERAL_FRAGMENT = /"(?:\\.|[^"\\])*"|'[^']*'|\\.|\$\{[^}]*\}|\$[?*@#!-]|\[\[|\]\]/g;
const SHELL_GLOB = /[*?]|\[[^\]\s]+\]/;
function shellGlobScan(line: string): boolean {
  const unquoted = line.replace(SHELL_LITERAL_FRAGMENT, fragment =>
    fragment.startsWith('"') && /\$\(|\x60/.test(fragment) ? fragment : "x");
  // A catch-all case arm does not enumerate anything.
  const patterns = unquoted.replace(/^\s*\*\s*\)/, "");
  return patterns.split(/[\s;&|()<>]+/).some(word => SHELL_GLOB.test(word));
}

function shellDirectoryScan(source: string): boolean {
  return source.split(/\r?\n/).filter(line => !line.trimStart().startsWith("#")).join("\n")
    .replace(/\\\n/g, "")
    .split("\n").some(line => commandDirectoryScan(line) || shellGlobScan(line));
}

// Method names also cover imports and receiver aliases. The qualified filter
// and the import cover fnmatch without treating every Python filter as a walk.
const PYTHON_DIRECTORY_SCAN = /\b(?:walk|fwalk|scandir|listdir|glob|iglob|iterdir|rglob|copytree|rmtree|make_archive|unpack_archive)\s*\(|\bfnmatch\s*\.\s*filter(?:false)?\s*\(|\bfrom\s+(?:glob|fnmatch)\s+import\b/;
const PYTHON_STRING = /"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'/g;
function pythonDirectoryScan(source: string): boolean {
  if (PYTHON_DIRECTORY_SCAN.test(source)) return true;
  const strings = [...source.matchAll(PYTHON_STRING)].map(match => match[1] ?? match[2]!);
  // String literals represent both shell command strings and subprocess argv.
  return commandDirectoryScan(strings.join(" "));
}

const BROWSER_SPEC = /^tests\/e2e\/[^/]+\.spec\.ts$/;

export function testTierProblems(
  tiers: TestTiers, groups: UnitTestGroups, files: ReadonlySet<string>, read: (file: string) => string,
  performanceFiles: ReadonlySet<string> = new Set(),
): string[] {
  const problems: string[] = [];
  for (const [file, entry] of Object.entries(tiers.unit)) {
    if (!files.has(file) || (!UNIT_FILE.test(file) && !RECOVERY_FILE.test(file))) {
      problems.push(`${file}: unknown unit test file`);
    }
    if (!["core", "select", "nightly"].includes(entry.tier)) problems.push(`${file}: unknown unit tier ${entry.tier}`);
    if (entry.pinnedCore && (entry.tier !== "core" || !entry.reason?.trim())) {
      problems.push(`${file}: pinned invariant test must stay core with a reason`);
    }
    if (entry.tier === "select" && !entry.triggers?.length) problems.push(`${file}: select tier needs path triggers`);
    const project = unitTestGroup(file, groups);
    // The current shared serial project supplies the serial-core subset.
    // write-protocol is the always-on dedicated part of that same unit lane.
    if (entry.tier === "core" && (!UNIT_FILE.test(file) || !["pure", "db-isolated", "serial", "serial-write-protocol"].includes(project) || performanceFiles.has(file))) {
      problems.push(`${file}: core test belongs to ${performanceFiles.has(file) ? "F-19" : project}`);
    }
  }
  for (const [file, entry] of Object.entries(tiers.browser)) {
    if (!files.has(file) || !BROWSER_SPEC.test(file)) problems.push(`${file}: unknown browser spec`);
    if (!["smoke", "select", "nightly"].includes(entry.tier)) problems.push(`${file}: unknown browser tier ${entry.tier}`);
  }
  for (const file of files) {
    if (!UNIT_FILE.test(file) && !RECOVERY_FILE.test(file)) continue;
    if (tierOf(file, unitTestGroup(file, groups), tiers) === "core") continue;
    const entry = tiers.unit[file];
    // The selector follows static script-to-script references directly.
    // Explicit triggers still cover the original inputs and computed paths.
    const closure = repositoryInputClosure(file, files, read, undefined, false);
    const triggers = (entry?.triggers ?? []).map(globToRegExp);
    for (const path of [...closure].sort()) {
      if (path !== file && !triggers.some(trigger => trigger.test(path))) {
        problems.push(`${file}: triggers do not cover ${path}`);
      }
    }
    if (!entry?.scans?.some(glob => glob.trim())) {
      const walker = [...repositoryInputClosure(file, files, read)].find(path => {
        if (path.endsWith(".sh")) return shellDirectoryScan(read(path));
        if (path.endsWith(".py")) return pythonDirectoryScan(read(path));
        return /\.(?:[cm]?[jt]sx?)$/.test(path) && DIRECTORY_SCAN.test(read(path));
      });
      if (walker) problems.push(`${file}: directory scan in ${walker} needs scans globs`);
    }
  }
  return problems;
}
