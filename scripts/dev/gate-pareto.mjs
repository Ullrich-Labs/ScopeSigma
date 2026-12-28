#!/usr/bin/env node
// Read archived nightly evidence and write review proposals beside the Sunday report.
// Usage: node scripts/dev/gate-pareto.mjs <run folder> [parity report] [config dir] [change archives]
import { lstatSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { browserReportCases } from "../../src/verification/browser-cases.mjs";
import { loadPerformanceLaneConfig } from "../../src/verification/performance-lane-config.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const array = value => Array.isArray(value) ? value : [];
const measured = value => Number.isFinite(value) && value >= 0;
const testFile = file => typeof file === "string" && /^(src|tests)\/(?:[\w-]+\/)*[\w.-]+\.(test|spec)\.ts$/.test(file);
const sourcePath = path => typeof path === "string" && /^(?:[\w.-]+\/)*[\w.-]+$/.test(path)
  && !path.split("/").some(part => part === "." || part === "..");
const dayMs = 86_400_000;
const dateOf = date => date.toISOString().slice(0, 10);
const median = values => {
  if (!values.length) return null;
  const ordered = [...values].sort((a, b) => a - b);
  return (ordered[Math.floor((ordered.length - 1) / 2)] + ordered[Math.floor(ordered.length / 2)]) / 2;
};
const runName = /^(\d{4})(\d{2})(\d{2})T\d{6}Z-[\w-]+$/;

function readJson(path) {
  try {
    if (lstatSync(path).isFile()) return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
  return null;
}

function folders(path) {
  try { return readdirSync(path, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort(); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    return [];
  }
}

function browserTimings(report) {
  if (!Array.isArray(report?.suites)) return null;
  // The shared reader resolves declaration sites to owning spec files and
  // normalizes case/project identities. Durations come from the raw attempts.
  function attempts(suite) {
    return [...array(suite.specs).flatMap(spec => array(spec.tests).map(test => array(test.results))),
      ...array(suite.suites).flatMap(attempts)];
  }
  try {
    const rows = browserReportCases(report);
    const results = report.suites.flatMap(attempts);
    return rows.flatMap((row, index) => {
      const runs = results[index];
      if (row.skipped || !runs?.length || runs.every(run => ["skipped", "interrupted"].includes(run.status))) return [];
      const durations = runs.map(run => run.duration);
      return [{ ...row, name: row.case, durationMs: durations.every(measured) ? durations.reduce((a, b) => a + b, 0) : null }];
    });
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return null;
  }
}

function readNight(run, folder) {
  // The nightly report reconciles JSON with logs and reruns. Use its inventory
  // and completeness markers instead of interpreting failures from timings.
  const report = readJson(join(run, "nightly-report.json"));
  const unavailable = new Set();
  const valid = report?.schema === 1 && Array.isArray(report.lanes) && Array.isArray(report.failures);
  if (!valid) unavailable.add("nightly-report.json");
  for (const source of array(report?.missingResultSources).filter(source => typeof source === "string")) unavailable.add(source);
  for (const lane of array(report?.lanes)) {
    if (lane?.resultsMissing) for (const source of array(lane.missingResultSources).filter(source => typeof source === "string")) unavailable.add(source);
  }

  const lanes = join(run, "evidence/lanes");
  const units = array(readJson(join(lanes, "unit-timings.json"))?.cases);
  const browser = browserTimings(readJson(join(lanes, "browser-result.json"))) ?? [];
  const axe = browserTimings(readJson(join(run, "axe/playwright.json"))) ?? [];
  const f19 = array(readJson(join(lanes, "f19-timings.json"))?.cases);
  const recovery = array(readJson(join(lanes, "recovery-vitest.json"))?.testResults).flatMap(suite =>
    array(suite?.assertionResults).filter(test => ["passed", "failed"].includes(test?.status)).map(test =>
      ({ file: typeof suite.name === "string" ? suite.name.replace(/^\/app\//, "") : null, name: test.fullName, durationMs: test.duration })));
  function timingRows(source, rows, lane, expected) {
    const observed = rows.filter(row => testFile(row?.file) && typeof row.name === "string");
    if ((expected && !observed.length) || observed.length !== rows.length || observed.some(row => !measured(row.durationMs))) {
      unavailable.add(source);
    }
    return observed.map(row => ({ ...row, lane }));
  }
  const count = lane => array(report?.lanes).find(row => row?.lane === lane)?.tests;
  const skipped = report?.result === "SKIPPED";
  const rows = [
    ...timingRows("unit-timings.json", units, "unit", !skipped),
    ...timingRows("recovery-vitest.json", recovery, "recovery", array(report?.failedPhases).includes("recovery")),
    ...timingRows("browser-result.json", browser, "e2e", !skipped),
    ...timingRows("f19-timings.json", f19, "f19", count("f19") > 0),
    ...timingRows("axe/playwright.json", axe, "axe", count("axe") > 0),
  ];
  if (count("unit") > units.length + recovery.length) unavailable.add("unit-timings.json or recovery-vitest.json");
  if (count("e2e") > browser.length) unavailable.add("browser-result.json");
  if (count("f19") > f19.length) unavailable.add("f19-timings.json");
  if (count("axe") > axe.length) unavailable.add("axe/playwright.json");
  const status = unavailable.size ? "partial" : skipped ? "skipped" : "complete";
  return { folder, status, unavailable: [...unavailable], rows, failures: valid ? report.failures : [] };
}

function sampleNights(run) {
  const match = basename(run).match(runName);
  if (!match) throw new Error("Expected a nightly run folder named YYYYMMDDTHHMMSSZ-suffix.");
  const date = new Date(match.slice(1).join("-") + "T00:00:00Z");
  const end = dateOf(date);
  const thursday = new Date(date.getTime() + (4 - (date.getUTCDay() || 7)) * dayMs);
  const year = thursday.getUTCFullYear();
  const week = Math.ceil((1 + (thursday - Date.UTC(year, 0, 1)) / dayMs) / 7);
  const days = Array.from({ length: 7 }, (_, index) => dateOf(new Date(date.getTime() - (6 - index) * dayMs)));
  const parent = dirname(run);
  const names = folders(parent).filter(name => runName.test(name) && name.slice(0, 16) <= basename(run).slice(0, 16));
  const nights = days.map(day => {
    const runs = names.filter(name => name.startsWith(day.replaceAll("-", ""))).map(name => readNight(join(parent, name), name));
    return { date: day, status: !runs.length ? "unavailable" : runs.some(row => row.status === "partial") ? "partial"
      : runs.every(row => row.status === "skipped") ? "skipped" : "complete", runs };
  });
  return { nights, end, week: `${year}-W${String(week).padStart(2, "0")}` };
}

function parityCoverage(report) {
  const coverage = new Map();
  function cover(file, patch) {
    if (!testFile(file)) return;
    if (!coverage.has(file)) coverage.set(file, new Map());
    coverage.get(file).set(patch.id, array(patch.paths).filter(sourcePath));
  }
  const patches = array(report?.patches);
  const valid = report?.schema === 1 && report.sourceDirty !== true && patches.length > 0;
  const unmeasured = [];
  for (const patch of valid ? patches : []) {
    const { verdict, runs } = patch?.measurement ?? {};
    if (!patch?.id || patch.error || !["change", "nightly"].includes(verdict) || runs?.cleanExpected?.status !== "pass") {
      unmeasured.push(patch?.id ?? null);
      continue;
    }
    if (array(runs.patchedExpected?.failed).some(row => row?.file === patch.expected?.file)) cover(patch.expected.file, patch);
    // The harness only confirms different failing cases when that selection also passed clean.
    if (verdict === "change" && runs.cleanSelected?.status === "pass") {
      for (const row of array(runs.patchedSelected?.failed)) cover(row?.file, patch);
    }
  }
  return { coverage, summary: { status: !valid ? "unavailable" : unmeasured.length ? "partial" : "complete",
    head: report?.head ?? null, unmeasured } };
}

function rank(nights, tiers, groups, performance, parity) {
  const byFile = new Map();
  const nestedGroups = new Set(Object.values(groups.serialGroups ?? {}).flatMap(group => group.files));
  function entry(row) {
    const { file, lane } = row;
    const config = tiers[lane === "e2e" ? "browser" : "unit"]?.[file];
    const tier = lane === "axe" ? "nightly"
      : lane === "e2e" ? ((array(row.tags).includes("@smoke") || config?.tier === "smoke") ? "core" : config?.tier === "nightly" ? "nightly" : "select")
      : lane === "unit" ? config?.tier ?? (groups.parallel?.includes(file) || groups.dbIsolated?.includes(file) ? "core" : "select")
      : "select";
    if (!byFile.has(file)) byFile.set(file, {
      file, lane, tier, config, timings: [], counts: [], catches: 0, unconfirmed: false,
      escapes: new Map(), smokeCases: new Map(), partialTimings: false,
    });
    const current = byFile.get(file);
    if (tier === "core") current.tier = "core";
    return current;
  }
  for (const night of nights) {
    const nightlySamples = new Map();
    const seen = new Set();
    for (const run of night.runs) {
      const files = new Map();
      for (const row of run.rows) {
        const current = entry(row);
        if (row.lane === "e2e" && array(row.tags).includes("@smoke")) {
          const key = JSON.stringify([row.name, row.project]);
          current.smokeCases.set(key, { name: row.name, project: row.project });
        }
        if (!files.has(row.file)) files.set(row.file, []);
        files.get(row.file).push(row);
      }
      for (const [file, rows] of files) {
        const current = byFile.get(file);
        if (!nightlySamples.has(file)) nightlySamples.set(file, []);
        const complete = rows.every(row => measured(row.durationMs));
        current.partialTimings ||= !complete || run.unavailable.some(source =>
          source.includes({ unit: "unit-timings", recovery: "recovery-vitest", e2e: "browser-result", f19: "f19-timings", axe: "axe/playwright" }[current.lane]));
        nightlySamples.get(file).push({ count: rows.length, duration: complete
          ? rows.reduce((sum, row) => sum + row.durationMs, 0) / 1000 : null });
      }
      for (const row of run.failures) {
        if (!testFile(row?.file) || !["unit", "recovery", "f19", "e2e", "axe"].includes(row.lane)) continue;
        const current = entry(row);
        if (row.label === "flaky under load") continue;
        if (row.label !== "fails alone" || typeof row.name !== "string") { current.unconfirmed = true; continue; }
        const key = JSON.stringify([row.file, row.name, row.project ?? null]);
        if (!seen.has(key)) current.catches++;
        seen.add(key);
        const evidence = array(row.changeGateSelection);
        const escaped = evidence.some(item => item?.tier === "change") &&
          evidence.every(item => ["change", "none"].includes(item?.tier) && item.selected === false);
        if (escaped && !array(row.tags).includes("@smoke")) current.escapes.set(key, { name: row.name, project: row.project });
      }
    }
    for (const [file, samples] of nightlySamples) {
      const current = byFile.get(file);
      current.counts.push(median(samples.map(sample => sample.count)));
      const duration = median(samples.map(sample => sample.duration).filter(measured));
      if (duration !== null) current.timings.push(duration);
    }
  }
  const incomplete = nights.some(night => night.status !== "complete");
  const files = [...byFile.values()].map(row => ({
    file: row.file, lane: row.lane, tier: row.tier, proposedTier: null,
    medianSeconds: median(row.timings), timingNights: row.timings.length,
    cases: median(row.counts), caseCoverage: !row.counts.length ? "unavailable" : row.partialTimings ? "at least" : "observed",
    realFailuresCaught: row.catches, catchCoverage: incomplete || row.unconfirmed ? "at least" : "observed",
  }));
  function promotionExclusion({ file, lane }) {
    if (lane === "unit" && nestedGroups.has(file)) return "The dedicated serial group requires manual review before promotion.";
    if (lane === "f19" || performance.files.includes(file)) return "The F-19 performance lane requires manual review before promotion.";
    if (lane === "recovery") return "The recovery lane requires manual review before promotion.";
    if (lane === "axe") return "The nightly axe audit requires manual review before promotion.";
    return null;
  }
  for (const file of files) {
    const observed = byFile.get(file.file);
    if (!observed.escapes.size) continue;
    const exclusion = promotionExclusion(file);
    if (exclusion) file.promotionExclusion = exclusion;
    else if (file.lane === "unit" && file.tier !== "core") file.proposedTier = "core";
    else if (file.lane === "e2e") {
      file.proposedTier = "@smoke";
      file.smokeCases = [...observed.escapes.values()];
    }
  }
  const fastestFirst = files.filter(row => ["unit", "e2e"].includes(row.lane) && row.tier === "core"
    && measured(row.medianSeconds) && !byFile.get(row.file).partialTimings).sort((a, b) => a.medianSeconds - b.medianSeconds);
  if (parity.summary.status === "complete") for (const row of fastestFirst) {
    const observed = byFile.get(row.file);
    const patches = parity.coverage.get(row.file);
    if (promotionExclusion(row) || row.medianSeconds <= 5 || row.realFailuresCaught || observed.unconfirmed
        || observed.config?.pinnedCore || !patches?.size) continue;
    const replacement = fastestFirst.find(candidate => candidate.medianSeconds < row.medianSeconds
      && candidate.proposedTier !== "select"
      && [...patches.keys()].every(id => parity.coverage.get(candidate.file)?.has(id)));
    if (replacement) {
      row.proposedTier = "select";
      row.replacement = replacement.file;
      row.plantedRegressions = [...patches.keys()];
      if (row.lane === "e2e") {
        row.smokeTagRemoval = { status: "requires review", cases: [...observed.smokeCases.values()] };
      }
    }
  }
  return files.sort((a, b) => a.file.localeCompare(b.file));
}

const pointer = key => String(key).replaceAll("~", "~0").replaceAll("/", "~1");

function tierPatch(files, tiers, parity) {
  return files.flatMap(row => {
    if (!row.proposedTier) return [];
    const section = row.lane === "e2e" ? "browser" : "unit";
    const old = tiers[section]?.[row.file];
    const path = `/${section}/${pointer(row.file)}`;
    const tier = row.proposedTier === "@smoke" ? "smoke" : row.proposedTier;
    const ops = old ? (old.tier === tier ? [] : [
      { op: "test", path: path + "/tier", value: old.tier }, { op: "replace", path: path + "/tier", value: tier },
    ]) : [{ op: "add", path, value: { tier } }];
    if (tier === "select" && !old?.triggers?.length) {
      // These are the measured planted paths. Review must verify the complete
      // repository-input closure and any scan globs before applying a demotion.
      const triggers = [...new Set([...parity.coverage.get(row.file).values()].flat())].sort();
      if (triggers.length) ops.push({ op: "add", path: path + "/triggers", value: triggers });
    }
    return ops;
  });
}

function lanePatch(config, archive, from, to) {
  // Full-nightly lane duration is not comparable to change-gate wall time.
  // An archived change record already attests to its exact selection/worker
  // fingerprint and whether its reference comparison was available.
  const records = folders(archive).map(folder => readJson(join(archive, folder, "gate-run.json"))).filter(row =>
    row?.schema === "scopesigma-gate-run/2" && row.tier === "change" && row.result === "PASS" && row.sourceDirty === "false"
    && typeof row.generatedAt === "string" && row.generatedAt.slice(0, 10) >= from && row.generatedAt.slice(0, 10) <= to);
  const updates = [];
  const observations = [];
  for (const [role, references] of Object.entries(config.recorded ?? {})) {
    for (const [fingerprint, reference] of Object.entries(references)) {
      for (const [lane, current] of Object.entries(reference.lanes)) {
        const values = records.filter(row => row.host === role && row.budgetTotal?.fingerprint === fingerprint
          && !row.budgetTotal?.workers?.retried).flatMap(row => array(row.lanes).filter(sample =>
          sample.lane === lane && sample.status === "PASS" && !sample.comparisonSkipped
          && sample.recordedSeconds === current.seconds && measured(sample.seconds)).map(sample => sample.seconds));
        const seconds = median(values);
        const proposed = seconds === null ? null : Math.ceil(seconds);
        observations.push({ role, fingerprint, lane, samples: values.length, medianSeconds: seconds,
          status: seconds === null ? "unavailable" : proposed < current.seconds ? "proposed" : "retained" });
        if (proposed === null || proposed >= current.seconds) continue;
        const path = `/recorded/${pointer(role)}/${pointer(fingerprint)}/lanes/${pointer(lane)}/seconds`;
        updates.push({ op: "test", path, value: current.seconds }, { op: "replace", path, value: proposed });
      }
    }
  }
  return { updates, observations };
}

const [folder, parityPath, config = join(root, "config"), changeArchive = join(root, "reports/private/gate")] = process.argv.slice(2);
if (!folder) throw new Error("Provide the current nightly run folder.");
const run = resolve(folder);
const { nights, end, week } = sampleNights(run);
const tiers = readJson(join(config, "gate/test-tiers.json"));
const groups = readJson(join(config, "unit-test-groups.json"));
const performance = loadPerformanceLaneConfig(undefined, pathToFileURL(resolve(config) + sep));
const budgets = readJson(join(config, "gate/lane-budgets.json"));
if (!tiers?.unit || !tiers.browser || !groups || !budgets) throw new Error("Gate configuration unavailable.");

const parityReportPath = resolve(parityPath || join(dirname(dirname(run)), "parity-report.json"));
const parity = parityCoverage(readJson(parityReportPath));
const files = rank(nights, tiers, groups, performance, parity);
const lanes = lanePatch(budgets, changeArchive, nights[0].date, end);
const output = join(run, `pareto-${week}`);
const write = (suffix, value) => writeFileSync(output + suffix, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
write(".json", {
  schema: 1, week, sample: nights.map(({ runs, ...night }) => ({
    ...night, runs: runs.map(({ folder, status, unavailable }) => ({ folder, status, unavailable })),
  })),
  parity: { ...parity.summary, path: parityReportPath }, files, recordedLanes: lanes.observations,
  review: [
    "Cases and seconds are medians of observed nightly file totals. Catch counts are confirmed case-nights.",
    "Verify repository-input trigger coverage and scan globs for demotions. Add the named @smoke tags for browser promotions.",
    "Browser smoke-tag removal requires review. Verify the named cases and any suite-level tags before applying a demotion.",
    "Timing values can decrease against matched change-gate evidence. Run parity again after selection changes.",
  ],
});
write(".patch.json", {
  "config/gate/test-tiers.json": tierPatch(files, tiers, parity),
  "config/gate/lane-budgets.json": lanes.updates,
});
