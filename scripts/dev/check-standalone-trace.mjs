import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { assertNoImageLibraries } from "./standalone-image-libraries.mjs";
import tracePolicy from "./standalone-trace-policy.json" with { type: "json" };

const context = process.env.STANDALONE_BUILD_CONTEXT ?? "full";
if (context !== "full" && context !== "bundle" && context !== "test-migration-bundle") {
  throw new Error(`Unknown standalone build context: ${context}`);
}
const expected = new Set(tracePolicy.files);
if (context === "full") {
  for (const file of tracePolicy.fullContextOnly) expected.add(file);
} else if (context === "test-migration-bundle") {
  expected.add("drizzle/9999_update_test_only.sql");
}

const standalone = ".next/standalone";
assertNoImageLibraries(standalone);

// Count symlinks as paths without following them, and skip only the two root directories.
function projectPaths(relative = "") {
  return readdirSync(join(standalone, relative), { withFileTypes: true }).flatMap(entry => {
    const path = relative ? `${relative}/${entry.name}` : entry.name;
    if (!entry.isDirectory()) return [path];
    if (path === ".next" || path === "node_modules") return [];
    return projectPaths(path);
  });
}

const actual = new Set(projectPaths());
const missing = [...expected].filter(file => !actual.has(file) || !lstatSync(join(standalone, file)).isFile());
const unexpected = [...actual].filter(file => !expected.has(file));

// The worker refuses recovery operations if only some recorded source paths are present.
// Keep this invariant even when adjusting the allowlist.
const sources = ".recovery-worker/sources.json";
const recorded = missing.includes(sources) ? [] : JSON.parse(readFileSync(join(standalone, sources), "utf8")).files;
const presentSources = recorded.filter(file => lstatSync(join(standalone, file), { throwIfNoEntry: false }) !== undefined);
// #197: public-snapshot builder inputs never ship; F-14 expects the directory itself absent, even when empty.
const forbiddenPaths = ["config/public-snapshot"].filter(path => lstatSync(join(standalone, path), { throwIfNoEntry: false }) !== undefined);
const traced = [...new Set([...unexpected, ...presentSources, ...forbiddenPaths])].sort();
if (missing.length || traced.length) {
  console.error(`Standalone output check failed. Missing: ${missing.sort().join(", ") || "none"}. Unexpectedly traced: ${traced.join(", ") || "none"}.`);
  process.exit(1);
}
console.log(`Standalone output check passed: ${actual.size} project files match the ${context} allowlist, ${recorded.length} recorded recovery sources absent and no forbidden image libraries.`);
