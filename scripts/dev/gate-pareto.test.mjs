import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("proposes tier and matching lane changes from two nights and names missing evidence", t => {
  const root = mkdtempSync(join(tmpdir(), "gate-pareto-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const slow = "src/domain/slow.test.ts";
  const fast = "src/domain/fast.test.ts";
  const escaped = "src/domain/escaped.test.ts";
  const slowSmoke = "tests/e2e/slow.spec.ts";
  const fastSmoke = "tests/e2e/fast.spec.ts";
  const serial = "src/domain/serial.test.ts";
  const performance = "src/domain/budget.test.ts";
  const spec = "tests/e2e/escaped.spec.ts";
  const run = day => join(root, "runs", `202701${day}T013000Z-fixture`);
  const write = (path, value) => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, JSON.stringify(value));
  };
  const fingerprint = "a".repeat(64);
  const sha = "b".repeat(40);
  const catchRow = { lane: "unit", file: escaped, name: "finds regression", label: "fails alone",
    changeGateSelection: [{ sha, tier: "change", selected: false }] };
  const browserCatch = { ...catchRow, lane: "e2e", file: spec, name: "browser finds regression", project: "chromium" };
  const serialCatch = { ...catchRow, file: serial };
  const performanceCatch = { ...catchRow, file: performance };
  for (const day of ["02", "03"]) {
    const archive = join(run(day), "evidence/lanes");
    const lanes = [{ lane: "unit", status: "PASS", tests: 5 }, { lane: "e2e", status: "PASS", tests: 3 }];
    write(join(run(day), "nightly-report.json"), { schema: 1, head: sha, lanes,
      failures: day === "02" ? [catchRow, browserCatch, serialCatch, performanceCatch] : [{ ...catchRow, label: "flaky under load" }],
      result: "FAIL" });
    write(join(archive, "unit-timings.json"), { cases: [
      { file: slow, name: "slow", durationMs: day === "02" ? 6000 : 8000 },
      { file: fast, name: "fast", durationMs: 1000 },
      { file: escaped, name: catchRow.name, durationMs: 20 },
      { file: serial, name: serialCatch.name, durationMs: 20 },
      { file: performance, name: performanceCatch.name, durationMs: 20 },
    ] });
    write(join(archive, "browser-result.json"), {
      stats: { expected: 0, unexpected: 1, flaky: 0 },
      suites: [{ title: "escaped.spec.ts", file: "escaped.spec.ts", specs: [{
        title: browserCatch.name, tags: [], tests: [{ projectName: "chromium", status: "unexpected",
          results: [{ status: "failed", duration: 750 }] }],
      }] }, ...[[slowSmoke, 8000], [fastSmoke, 1000]].map(([file, duration]) => ({
        title: file.split("/").at(-1), file: file.split("/").at(-1), specs: [{
          title: "covers the planted browser regression", tags: ["@smoke"], tests: [{
            projectName: "chromium", status: "expected", results: [{ status: "passed", duration }],
          }],
        }],
      }))],
    });
    write(join(root, "changes", day, "gate-run.json"), {
      schema: "scopesigma-gate-run/2", tier: "change", result: "PASS", sourceDirty: "false",
      generatedAt: `2027-01-${day}T09:00:00Z`, host: "reference", budgetTotal: { fingerprint },
      lanes: [{ lane: "unit", seconds: day === "02" ? 14 : 18, status: "PASS", recordedSeconds: 20 }],
    });
  }
  mkdirSync(join(root, "runs/20270101T013000Z-partial"));
  const parity = join(root, "parity.json");
  write(parity, { schema: 1, head: sha, sourceDirty: false, patches: [{
    id: "01", paths: ["src/domain/feature.ts"], expected: { file: slow }, measurement: { verdict: "change", runs: {
      cleanExpected: { status: "pass" }, patchedExpected: { failed: [{ file: slow }] },
      patchedSelected: { failed: [{ file: fast }] }, cleanSelected: { status: "pass" },
    } },
  }, {
    id: "02", paths: ["src/app/feature.ts"], expected: { file: slowSmoke }, measurement: { verdict: "change", runs: {
      cleanExpected: { status: "pass" }, patchedExpected: { failed: [{ file: slowSmoke }] },
      patchedSelected: { failed: [{ file: fastSmoke }] }, cleanSelected: { status: "pass" },
    } },
  }] });
  const config = join(root, "config");
  const tiers = { unit: { [slow]: { tier: "core" }, [fast]: { tier: "core" }, [escaped]: { tier: "select" } },
    browser: { [spec]: { tier: "select" }, [slowSmoke]: { tier: "smoke" } } };
  write(join(config, "gate/test-tiers.json"), tiers);
  write(join(config, "unit-test-groups.json"), {
    parallel: [slow, fast, escaped], serialGroups: { dedicated: { files: [serial] } },
  });
  const manifest = join(config, "gate/performance-lane.json");
  write(manifest, { files: [performance], triggers: [] });
  write(join(config, "gate/lane-budgets.json"), {
    recorded: { reference: { [fingerprint]: { lanes: { unit: { seconds: 20, budgetSeconds: 25 } } } } },
  });

  const invoke = () => spawnSync(process.execPath, ["scripts/dev/gate-pareto.mjs", run("03"), parity, config, join(root, "changes")],
    { encoding: "utf8" });
  const runRefresh = () => {
    const result = invoke();
    assert.equal(result.status, 0, result.stderr);
    const output = join(run("03"), "pareto-2026-W53");
    return [".json", ".patch.json"].map(suffix => {
      const result = JSON.parse(readFileSync(output + suffix, "utf8"));
      unlinkSync(output + suffix);
      return result;
    });
  };
  const [report, patch] = runRefresh();
  assert.equal(report.sample.length, 7);
  assert.deepEqual(report.sample.filter(row => row.status === "unavailable").map(row => row.date),
    ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31"]);
  assert.deepEqual(report.sample.find(row => row.date === "2027-01-01").runs, [
    { folder: "20270101T013000Z-partial", status: "partial", unavailable: ["nightly-report.json", "unit-timings.json", "browser-result.json"] },
  ]);
  const row = file => report.files.find(entry => entry.file === file);
  assert.equal(row(slow).medianSeconds, 7);
  assert.equal(row(slow).cases, 1);
  assert.equal(row(slow).proposedTier, "select");
  assert.equal(row(slow).replacement, fast);
  assert.equal(row(escaped).realFailuresCaught, 1);
  assert.equal(row(escaped).catchCoverage, "at least");
  assert.equal(row(escaped).proposedTier, "core");
  assert.equal(row(spec).medianSeconds, 0.75);
  assert.equal(row(spec).proposedTier, "@smoke");
  assert.deepEqual(row(spec).smokeCases, [{ name: browserCatch.name, project: "chromium" }]);
  assert.equal(row(slowSmoke).medianSeconds, 8);
  assert.equal(row(slowSmoke).tier, "core");
  assert.equal(row(slowSmoke).proposedTier, "select");
  assert.equal(row(slowSmoke).replacement, fastSmoke);
  assert.deepEqual(row(slowSmoke).plantedRegressions, ["02"]);
  assert.deepEqual(row(slowSmoke).smokeTagRemoval, {
    status: "requires review",
    cases: [{ name: "covers the planted browser regression", project: "chromium" }],
  });
  assert.equal(row(fastSmoke).proposedTier, null);
  assert.equal(row(serial).realFailuresCaught, 1);
  assert.equal(row(serial).proposedTier, null);
  assert.match(row(serial).promotionExclusion, /dedicated serial group/);
  assert.equal(row(performance).realFailuresCaught, 1);
  assert.equal(row(performance).proposedTier, null);
  assert.match(row(performance).promotionExclusion, /F-19/);
  assert.deepEqual(patch["config/gate/test-tiers.json"].filter(op => op.op === "replace").map(op => op.value),
    ["core", "select", "smoke", "select"]);
  assert.deepEqual(patch["config/gate/test-tiers.json"].filter(op => op.path.startsWith("/browser/tests~1e2e~1slow.spec.ts")), [
    { op: "test", path: "/browser/tests~1e2e~1slow.spec.ts/tier", value: "smoke" },
    { op: "replace", path: "/browser/tests~1e2e~1slow.spec.ts/tier", value: "select" },
    { op: "add", path: "/browser/tests~1e2e~1slow.spec.ts/triggers", value: ["src/app/feature.ts"] },
  ]);
  assert.deepEqual(patch["config/gate/lane-budgets.json"].at(-1), {
    op: "replace", path: `/recorded/reference/${fingerprint}/lanes/unit/seconds`, value: 16,
  });
  assert.deepEqual(JSON.parse(readFileSync(join(config, "gate/test-tiers.json"), "utf8")), tiers);

  // A planned-only parity result, an unknown replay and an unmatched reference
  // must not be treated as measured redundancy, confirmed escape or comparable cost.
  write(parity, { schema: 1, head: sha, patches: [{ id: "01", expected: { file: slow } }] });
  write(join(run("02"), "nightly-report.json"), { schema: 1, failures: [
    { ...catchRow, changeGateSelection: [{ sha, tier: "full", selected: null }] },
  ], lanes: [] });
  const [incomplete] = runRefresh();
  assert.equal(incomplete.parity.status, "partial");
  assert.equal(incomplete.files.find(entry => entry.file === slow).proposedTier, null);
  assert.equal(incomplete.files.find(entry => entry.file === escaped).proposedTier, null);

  write(manifest, { files: [], triggers: [] });
  const invalid = invoke();
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /performance-lane\.json.*No F-19 budget test files found/);
  assert.equal(existsSync(join(run("03"), "pareto-2026-W53.json")), false);
  assert.equal(existsSync(join(run("03"), "pareto-2026-W53.patch.json")), false);
});

test("the Sunday refresh follows a skipped nightly report and its own failure preserves the verdict",
  { skip: process.platform !== "linux" }, t => {
    const root = mkdtempSync(join(tmpdir(), "gate-pareto-sunday-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const state = join(root, "state");
    const bin = join(root, "bin");
    mkdirSync(state);
    mkdirSync(bin);
    const sha = "a".repeat(40);
    writeFileSync(join(state, "last-full-audit-pass"), sha + "\n");
    writeFileSync(join(bin, "git"), `#!/bin/bash
case " $* " in
  *" fetch "*) exit 0 ;;
  *" rev-parse "*) echo ${sha} ;;
  *) exit 9 ;;
esac
`, { mode: 0o700 });
    writeFileSync(join(bin, "date"), `#!/bin/bash
case "$*" in
  "-u +%u") echo 7 ;;
  *) echo 20270103T013000Z ;;
esac
`, { mode: 0o700 });
    writeFileSync(join(bin, "node"), `#!/bin/bash
case "$1" in
  */gate-pareto.mjs)
    [ -f "$2/nightly-report.json" ] || exit 9
    if [ "${"$"}{PARETO_FAIL:-0}" = 1 ]; then exit 12; fi ;;
esac
exec "$FIXTURE_NODE" "$@"
`, { mode: 0o700 });
    writeFileSync(join(bin, "cleanup"), "exit 0\n");
    for (const fail of ["0", "1"]) {
      const result = spawnSync("bash", ["scripts/nightly-gate.sh"], { encoding: "utf8", env: {
        ...process.env, PATH: bin + ":" + process.env.PATH, FIXTURE_NODE: process.execPath,
        NIGHTLY_PARITY_REPORT: "", NIGHTLY_CHANGE_ARCHIVE: join(root, "changes"),
        NIGHTLY_STATE_DIR: state, NIGHTLY_GATE_LOCK: join(root, "unused-gate-lock"),
        NIGHTLY_TASK_CLEANUP: join(bin, "cleanup"), PARETO_FAIL: fail,
      } });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /already passed/);
      const warning = /weekly Pareto refresh failed; see (.*)\/pareto.log/.exec(result.stderr);
      if (fail === "1") {
        assert.ok(warning);
        assert.equal(JSON.parse(readFileSync(join(warning[1], "nightly-report.json"), "utf8")).result, "SKIPPED");
      } else {
        assert.equal(warning, null);
        const runs = join(state, "runs");
        const folder = readdirSync(runs)[0];
        const report = JSON.parse(readFileSync(join(runs, folder, "pareto-2026-W53.json"), "utf8"));
        assert.equal(report.sample.at(-1).status, "skipped");
        assert.equal(report.parity.status, "unavailable");
        assert.equal(report.parity.path, join(state, "parity-report.json"));
      }
    }
    assert.equal(existsSync(join(root, "unused-gate-lock")), false);
  });
