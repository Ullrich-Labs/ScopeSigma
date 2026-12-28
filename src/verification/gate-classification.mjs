// Shared by the dependency-free host wrapper and the container runner.
export const RELEASE_TAG = /^v[0-9]/;

/** `**` spans directories (`dir/**` and `**\/x` also match zero directories), `*` and `?` stay inside one segment. */
export function globToRegExp(glob) {
  let source = "";
  for (let index = 0; index < glob.length; index++) {
    const char = glob[index];
    if (char === "*" && glob[index + 1] === "*") {
      const slashAfter = glob[index + 2] === "/";
      source += slashAfter ? "(?:.*/)?" : ".*";
      index += slashAfter ? 2 : 1;
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${source}$`);
}

const compiled = new WeakMap();
function ruleMatches(rule, path) {
  let pattern = compiled.get(rule);
  if (!pattern) compiled.set(rule, pattern = globToRegExp(rule.pattern));
  return pattern.test(path);
}

export function gateRuleForPath(path, map) {
  return map.rules.find(rule => ruleMatches(rule, path));
}

const TEST_PATH = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

export function isTestSupportPath(path) {
  return path.startsWith("tests/") && !TEST_PATH.test(path);
}

/** Gate setup can reach application code, whose changes still follow product rules. */
export function isGateDependencyPath(path) {
  return /^(?:scripts|config|src\/verification)\//.test(path) || /^src\/config\/verification-database-[^/]+\.ts$/.test(path) || isTestSupportPath(path);
}

/** First matching rule wins; an unmapped path selects the full gate. */
export function classifyPath(path, map) {
  if (isGateDependencyPath(path) && map.fullDependencies?.includes(path)) {
    return { path, class: "full", reason: "dependency of a gate entry point", pattern: path };
  }
  const rule = gateRuleForPath(path, map);
  if (!rule) return { path, class: "full", reason: "unmapped path: full gate by default", pattern: null };
  return { path, class: rule.class, reason: rule.reason, pattern: rule.pattern };
}

export function selectGate(changedPaths, map, options = {}) {
  const paths = [...new Set(changedPaths.map(path => path.trim()).filter(Boolean))];
  const decisions = paths.map(path => classifyPath(path, map));
  const forced = options.forceFull === true;
  const full = reason => ({ tier: "full", forced, reason, decisions, browserSpecs: [], isolatedSpecs: [] });
  if (forced) return full("full gate forced (--full)");
  if (options.releaseTag && RELEASE_TAG.test(options.releaseTag)) return full(`release tag ${options.releaseTag} requires full verification`);
  if (decisions.length === 0) return full("no changed paths: a smaller tier cannot be proven");
  const fullPaths = decisions.filter(row => row.class === "full");
  if (fullPaths.length > 0) return full(`${fullPaths.length} path(s) in a full-gate class or unmapped`);
  const changePaths = decisions.filter(row => row.class === "change");
  if (changePaths.length === 0) return { tier: "none", forced, reason: "documentation and rules only: no application gate (D-147)", decisions, browserSpecs: [], isolatedSpecs: [] };
  const specPattern = globToRegExp(map.specPattern);
  const specs = new Set(map.smokeSpecs);
  const isolated = new Map();
  for (const row of changePaths) {
    const rule = map.rules.find(rule => rule.pattern === row.pattern);
    for (const spec of rule?.specs ?? []) specs.add(spec);
    for (const entry of rule?.isolatedSpecs ?? []) isolated.set(`${entry.project}\0${entry.spec}`, entry);
    if (specPattern.test(row.path)) specs.add(row.path);
  }
  return { tier: "change", forced, reason: `${changePaths.length} change-gate path(s), no full-gate path`, decisions, browserSpecs: [...specs].sort(), isolatedSpecs: [...isolated.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, entry]) => entry) };
}
