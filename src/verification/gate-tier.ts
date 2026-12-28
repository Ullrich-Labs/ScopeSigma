/**
 * Tier selection for the verification gate (D-148 / ADR-082). Pure: the caller
 * supplies the changed paths and the tracked map (config/gate/gate-map.json).
 */
import { globToRegExp, isGateDependencyPath, RELEASE_TAG } from "./gate-classification.mjs";
export { classifyPath, gateRuleForPath, globToRegExp, isGateDependencyPath, isTestSupportPath, selectGate } from "./gate-classification.mjs";
import type { UnitTestGroups } from "./unit-test-groups";

export type GateClass = "full" | "change" | "none";
export type GateTier = GateClass;

export interface IsolatedSpec { project: string; spec: string }
export interface GateRule { pattern: string; class: GateClass; reason: string; clientOnly?: boolean; specs?: string[]; isolatedSpecs?: IsolatedSpec[] }
type UnitSuiteRule = { name: string; triggers: string[] } & ({ files: string[] } | { serialGroup: string });
export interface GateMap { schema?: 2; fullDependencies?: readonly string[]; recoveryTriggers?: string[]; integrityTriggers?: string[]; specPattern: string; smokeSpecs: string[]; rules: GateRule[]; unitSuites?: UnitSuiteRule[] }
export interface PathDecision { path: string; class: GateClass; reason: string; pattern: string | null }
export interface GateSelection { tier: GateTier; forced: boolean; reason: string; decisions: PathDecision[]; browserSpecs: string[]; isolatedSpecs: IsolatedSpec[] }
export interface GateOptions { forceFull?: boolean; releaseTag?: string }
interface UnitSuiteDecision { name: string; files: readonly string[]; runs: boolean; reason: string }

/** The independent project for browserSpecs; isolatedSpecs run separately after it. */
export const FAST_BROWSER_PROJECT = "chromium";
/** Reviewed opt-in projects safe to run standalone on a fresh seed (#168).
 * gate-tier.test.ts pins these to isolated projects in config/playwright.config.ts.
 */
export const FAST_ISOLATED_PROJECTS: readonly string[] = ["chromium-configured-calculators"];
const CLASSES: readonly GateClass[] = ["full", "change", "none"];
/** Select optional unit suites independently of the tier. Release groups use their reviewed fixture bindings. */
export function selectUnitSuites(paths: readonly string[], map: GateMap, groups: UnitTestGroups, options: GateOptions = {}): UnitSuiteDecision[] {
  const forcedReason = options.forceFull ? "forced by --full"
    : options.releaseTag && RELEASE_TAG.test(options.releaseTag) ? `release tag ${options.releaseTag}` : undefined;
  return (map.unitSuites ?? []).map(suite => {
    const group = "serialGroup" in suite ? groups.serialGroups?.[suite.serialGroup] : undefined;
    const files = "files" in suite ? suite.files : group?.files;
    if (!files?.length) throw new Error(`Unit suite ${suite.name} must name test files or a configured serial group.`);
    if (forcedReason) return { name: suite.name, files, runs: true, reason: forcedReason };
    if (paths.length === 0) return { name: suite.name, files, runs: true, reason: "no changed paths: a smaller selection cannot be proven" };

    const exactPaths = new Set([...files, ...Object.keys(group?.fixtureRoots ?? {})]);
    const triggers = suite.triggers.map(pattern => ({ pattern, regex: globToRegExp(pattern) }));
    for (const path of paths) {
      const pattern = exactPaths.has(path) ? path : triggers.find(trigger => trigger.regex.test(path))?.pattern;
      if (pattern) return { name: suite.name, files, runs: true, reason: `${path} matches ${pattern}` };
    }
    return { name: suite.name, files, runs: false, reason: "no changed path matches its triggers" };
  });
}

/** Structural problems of a map; `files` is the repository file set used to check named specs. */
export function gateMapProblems(map: GateMap, files: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  for (const file of map.fullDependencies ?? []) {
    if (!files.has(file)) problems.push(`full dependency ${file} does not exist`);
    if (!isGateDependencyPath(file)) problems.push(`full dependency ${file} must be gate tooling or test support`);
  }
  const specPattern = globToRegExp(map.specPattern);
  const checkSpec = (spec: string, where: string) => {
    if (!specPattern.test(spec)) problems.push(`${where}: ${spec} is not a browser spec path`);
    else if (!files.has(spec)) problems.push(`${where}: ${spec} does not exist`);
  };
  map.smokeSpecs.forEach(spec => checkSpec(spec, "smokeSpecs"));
  for (const suite of map.unitSuites ?? []) {
    if ("files" in suite) {
      for (const file of suite.files) {
        if (!files.has(file)) problems.push(`unit suite ${suite.name}: ${file} does not exist`);
      }
    }
  }
  for (const rule of map.rules) {
    const where = `rule ${rule.pattern}`;
    if (!CLASSES.includes(rule.class)) problems.push(`${where}: unknown class ${String(rule.class)}`);
    if (!rule.reason?.trim()) problems.push(`${where}: missing reason`);
    if (rule.class !== "full" && /^\*\*?$/.test(rule.pattern.split("/")[0]!)) problems.push(`${where}: a ${rule.class} rule must start with a literal top-level segment`);
    if (rule.specs && rule.class !== "change") problems.push(`${where}: specs are only meaningful on a change rule, not ${rule.class}`);
    rule.specs?.forEach(spec => checkSpec(spec, where));
    if (rule.isolatedSpecs && rule.class !== "change") problems.push(`${where}: isolatedSpecs are only meaningful on a change rule, not ${rule.class}`);
    for (const entry of rule.isolatedSpecs ?? []) {
      checkSpec(entry.spec, `${where} isolatedSpecs`);
      if (!FAST_ISOLATED_PROJECTS.includes(entry.project)) problems.push(`${where}: isolated project ${entry.project} is not allowed`);
      if (map.smokeSpecs.includes(entry.spec) || map.rules.some(candidate => candidate.specs?.includes(entry.spec))) problems.push(`${where}: ${entry.spec} is also listed in chromium specs`);
    }
  }
  return problems;
}

export interface GateCommand { command: string; argv: string[] }
