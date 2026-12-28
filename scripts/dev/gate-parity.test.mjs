import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { assess, createRetirementCheck, discoverBrowserCases, measurePatch, replayHistory, reportCases, runSelectedTests, selectedCases, selectionFor } from "./gate-parity.mjs";

const expected = { file: "src/example.test.ts", case: "rejects the invalid action" };
const other = { file: "src/another.test.ts", case: "leaves state intact" };
const pass = (...passed) => ({ status: "pass", passed, failed: [] });
const fail = (...failed) => ({ status: "fail", passed: [], failed });
const error = { status: "error", passed: [], failed: [] };

test("measures each comparison against clean code and restores the patch before any clean repeat", async () => {
  const cases = [
    ["expected case fails only on patched code", fail(expected), fail(expected), null, "change"],
    ["other selected case regresses", pass(expected), fail(other), pass(other), "change"],
    ["unrelated failure is present on clean code", fail(expected), fail(other), fail(other), "error"],
    ["failing case never ran on clean code", fail(expected), fail(other), pass(expected), "error"],
    ["only the expected case catches the regression", fail(expected), pass(other), null, "nightly"],
    ["neither side catches the patch", pass(expected), pass(other), null, "missed"],
    ["patched selection crashes", fail(expected), error, null, "error"],
    ["patched expected run crashes", error, null, null, "error"],
  ];
  for (const [name, patchedExpected, patchedSelected, cleanSelected, verdict] of cases) {
    let patched = false;
    const result = await measurePatch(expected, {
      now: (() => { let time = 0; return () => time += 250; })(),
      withPatch: async run => {
        assert.equal(patched, false);
        patched = true;
        try { await run(); } finally { patched = false; }
      },
      runExpected: async label => {
        assert.equal(label, patched ? "patched-expected" : "clean-expected");
        return patched ? patchedExpected : pass(expected);
      },
      runSelected: async label => {
        assert.equal(label, patched ? "patched-selected" : "clean-selected");
        return patched ? patchedSelected : cleanSelected;
      },
    });
    assert.equal(result.verdict, verdict, name);
    assert.equal(result.seconds, 0.25, name);
    assert.equal(patched, false, name);
  }
});

test("requires a clean selected control when different variants fail", async () => {
  const first = { ...expected, case: "rejects input A", title: "rejects input A" };
  const second = { ...expected, case: "rejects input B", title: "rejects input B" };
  const result = await measurePatch({ ...expected, case: "rejects input", variants: true }, {
    now: () => 0,
    withPatch: async run => run(),
    runExpected: async label => label === "clean-expected" ? pass(first, second) : { ...fail(first), passed: [second] },
    runSelected: async () => fail(second),
  });
  assert.equal(result.verdict, "error");
  assert.match(result.reason, /same selection failed on clean code/);
});

test("a selection fixture cannot substitute an unrelated failing case", async () => {
  const result = await measurePatch(expected, {
    now: () => 0,
    expectedCaseRequired: true,
    withPatch: async run => run(),
    runExpected: async label => label === "clean-expected" ? pass(expected) : fail(expected),
    runSelected: async () => fail(other),
  });
  assert.equal(result.verdict, "error");
  assert.match(result.reason, /intended case/);
});

test("reports catch rates per selection kind and counts planned patches separately", () => {
  const patch = (id, mechanism, verdict) => ({
    id, area: "screens", description: id, selectionKind: mechanism, selection: { kind: "selected", mechanism },
    ...(verdict && { measurement: { verdict } }),
  });
  const report = assess([
    patch("01", "closure", "change"), patch("02", "closure", "nightly"),
    patch("03", "scan", "change"), patch("04", "scan"),
    { ...patch("05", "scan"), error: "Patch does not apply" },
    { ...patch("06", "trigger"), error: "Patch does not apply" },
    { ...patch("07", "closure"), selection: { kind: "not selected" }, error: "Expected closure selection, got not selected" },
  ], []);
  assert.deepEqual(report.bySelectionKind, {
    closure: { measured: 2, caught: 1, planned: 0, planningErrors: 1, rate: 0.5 },
    scan: { measured: 1, caught: 1, planned: 1, planningErrors: 1, rate: 1 },
    trigger: { measured: 0, caught: 0, planned: 0, planningErrors: 1, rate: null },
  });
  assert.equal(report.counts.planningErrors, 3);
  assert.ok(report.blockers.some(blocker => blocker.includes("07 — Expected closure selection, got not selected")));
  assert.ok(report.blockers.some(blocker => blocker.includes("06 — Patch does not apply")));
  assert.ok(report.blockers.some(blocker => blocker.includes("02 — requires per-change coverage")));
});

test("reports captured diagnostics when the browser listing does not produce Playwright JSON", () => {
  assert.throws(() => discoverBrowserCases(["tests/e2e/example.spec.ts"], (argv, reportPath) => {
    assert.deepEqual(argv, ["pnpm", "test:e2e:gate", "--list", "--pass-with-no-tests", "--reporter=json", "tests/e2e/example\\.spec\\.ts$"]);
    writeFileSync(reportPath, "pnpm could not verify dependencies");
    return { status: 0, stdout: "No browser report produced.", stderr: "Dependency policy details." };
  }), {
    message: "Playwright discovery did not produce a valid JSON report.\nDependency policy details.\nNo browser report produced.",
  });
});

test("contains the container mount inside a private host discovery directory", () => {
  assert.deepEqual(discoverBrowserCases(["tests/e2e/example.spec.ts"], (_argv, reportPath) => {
    const mount = dirname(reportPath);
    const privateParent = statSync(dirname(mount));
    assert.equal(privateParent.mode & 0o777, 0o700);
    assert.equal(privateParent.uid, process.getuid());
    writeFileSync(reportPath, JSON.stringify({ suites: [] }));
    return { status: 0 };
  }), []);
});

test("refuses discovery when the private directory belongs to another user", t => {
  const otherUser = process.getuid() + 1;
  t.mock.method(process, "getuid", () => otherUser);
  const run = t.mock.fn();
  assert.throws(() => discoverBrowserCases(["tests/e2e/example.spec.ts"], run), /must be owned by the current user/);
  assert.equal(run.mock.callCount(), 0);
});

test("collects qualified Playwright cases with normalized tags and skipped status", () => {
  const file = "scope.spec.ts";
  const chromium = { projectName: "chromium", expectedStatus: "passed", results: [] };
  const report = { suites: [{ title: file, file, suites: [{ title: "Scope", file, suites: [{
    title: "Editing", file, specs: [{ file, title: "changes a row", tags: ["smoke", "@core"],
      tests: [chromium, { ...chromium, projectName: "chromium-isolated", expectedStatus: "skipped" }] }],
  }] }] }] };
  assert.deepEqual(reportCases(report, true), [
    { file: "tests/e2e/scope.spec.ts", case: "Scope > Editing > changes a row", title: "changes a row",
      project: "chromium", tags: ["@smoke", "@core"], status: undefined, skipped: false },
    { file: "tests/e2e/scope.spec.ts", case: "Scope > Editing > changes a row", title: "changes a row",
      project: "chromium-isolated", tags: ["@smoke", "@core"], status: undefined, skipped: true },
  ]);
});

test("retains a confirmed assertion failure alongside unrelated suite setup errors", async () => {
  const fixture = mkdtempSync(join(tmpdir(), "parity-selected-"));
  try {
    writeFileSync(join(fixture, "gate-run.json"), JSON.stringify({
      tier: "change", sourceDirty: "true", result: "FAIL", lanes: [{ lane: "unit", status: "FAIL" }],
    }));
    writeFileSync(join(fixture, "unit.json"), JSON.stringify({ testResults: [
      { name: "/app/" + expected.file, status: "failed",
        assertionResults: [{ ancestorTitles: [], title: expected.case, status: "failed" }] },
      { name: "/app/" + other.file, status: "failed", message: "Unrelated suite setup failed", assertionResults: [] },
    ] }));
    const runSelected = async () => selectedCases(fixture, 1);
    for (const [patchedExpected, verdict] of [[fail(expected), "change"], [pass(expected), "error"]]) {
      const result = await measurePatch(expected, {
        now: () => 0,
        withPatch: async run => run(),
        runExpected: async label => label === "clean-expected" ? pass(expected) : patchedExpected,
        expectedCaseRequired: true,
        runSelected,
      });
      assert.equal(result.verdict, verdict);
      if (verdict === "error") assert.match(result.reason, /without valid test evidence/);
      assert.deepEqual(result.runs.patchedSelected.setupErrors,
        ["Selected unit src/another.test.ts: Unrelated suite setup failed"]);
    }
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

test("refuses to count a test that never ran on the clean control", async () => {
  const unexpected = () => assert.fail("No patch or selection should run without a clean control");
  const result = await measurePatch(expected, {
    now: () => 0,
    runExpected: async () => pass(other),
    withPatch: unexpected,
    runSelected: unexpected,
  });
  assert.equal(result.verdict, "error");
  assert.match(result.reason, /did not pass on clean code/);
});

test("accepts an explained night-only screen at exactly 80% and rejects each adoption violation", () => {
  const patch = (id, verdict, area = "screens", nightOnlyReason = "Long workflow") => ({
    id, description: "Example", area, nightOnlyReason, selection: { kind: "always-on" },
    ...(verdict && { measurement: { verdict, reason: "Evidence" } }),
  });
  const caught = ["01", "02", "03", "04"].map(id => patch(id, "change"));
  const atThreshold = assess([...caught, patch("05", "nightly")], []);
  assert.equal(atThreshold.accepted, true);
  assert.equal(atThreshold.share, 0.8);
  const history = [{ class: "REAL-PRODUCT", head: "123", file: other.file, case: other.case, tier: "nightly" }];
  const below = assess([...caught, patch("05", "nightly", "data-writes"), patch("06", "nightly", "screens", ""),
    patch("07", "missed"), patch("08", "error"), patch("09", null)], history);
  assert.equal(below.accepted, false);
  assert.deepEqual(below.counts, { run: 8, planned: 1, planningErrors: 0, change: 4, nightly: 2, missed: 1, error: 1 });
  assert.deepEqual(below.blockers, [
    "05 Example — requires per-change coverage", "06 Example — night-only reason required",
    "07 Example — Evidence", "08 Example — Evidence", "09 Example — planned only",
    "Per-change share is below 80% of caught patches",
    "Historical product failure 123 src/another.test.ts leaves state intact — nightly",
  ]);
});

test("reports case-level browser coverage and the unit selections in a gate plan", () => {
  const spec = "tests/e2e/example.spec.ts", whole = "tests/e2e/whole.spec.ts", groupFile = "src/group.test.ts";
  const recovery = "tests/recovery/example.test.ts", performance = "src/performance.test.ts";
  const plan = {
    unit: { files: [other.file], groups: ["write-protocol"], recovery: true, performance: false },
    browser: { specs: [spec], wholeSpecs: [whole] },
    reasons: [{ suite: expected.file, reason: "always-on unit test" }, { suite: other.file, reason: "path trigger" }],
  };
  const groups = { serialGroups: { "write-protocol": { files: [groupFile] } } };
  for (const [file, tags, kind] of [
    [spec, ["@smoke"], "always-on"], [spec, ["@core"], "selected"], [spec, [], "not selected"],
    [whole, [], "selected"], ["tests/e2e/outside.spec.ts", ["@core"], "not selected"],
    [expected.file, [], "always-on"], [other.file, [], "selected"], [groupFile, [], "always-on"],
    [recovery, [], "selected"], [performance, [], "not selected"], ["src/unknown.test.ts", [], "not selected"],
  ]) {
    assert.equal(selectionFor({ file }, plan, { groups, performance: { files: [performance] }, tags }).kind, kind, file);
  }
});

test("replays historical cases using recorded paths, Git fallback or an explicit unknown", () => {
  const row = { file: expected.file, cases: ["suite > " + expected.case], class: "REAL-PRODUCT" };
  const rows = [
    { ...row, head: "recorded", changedPaths: ["src/example.ts"] },
    { ...row, head: "fallback" },
    { ...row, head: "absent" },
    { ...row, head: "no-test", file: "src/deleted.test.ts", changedPaths: ["src/example.ts"] },
    { ...row, head: "flake", class: "FLAKY-LOAD" },
  ];
  const replay = replayHistory(rows, {
    planFor: paths => paths[0] === "src/example.ts" ? {
      tier: "change",
      classify: test => {
        assert.deepEqual(test, { ...expected, case: "suite > " + expected.case, title: expected.case });
        return { kind: "always-on", reason: "core" };
      },
    } : { tier: "full" },
    diffFor: row => row.head === "fallback" ? { paths: ["config/gate/gate-map.json"], source: "first parent" } : undefined,
    casesFor: file => file === expected.file ? [{ case: "suite > " + expected.case, title: expected.case }] : [],
  });
  assert.deepEqual(replay.map(row => row.tier), ["change", "full", "unknown", "unknown"]);
  assert.deepEqual(replay.map(row => row.pathsSource), ["recorded", "first parent", undefined, "recorded"]);
});

test("historical replay credits only a case that still exists and can be identified", () => {
  const row = { file: expected.file, class: "REAL-PRODUCT", changedPaths: ["src/example.ts"] };
  const replay = replayHistory([{ ...row, cases: ["removed", "same name", "first > same name"] }], {
    planFor: () => ({ tier: "change", classify: () => ({ kind: "always-on", reason: "core" }) }),
    diffFor: () => undefined,
    casesFor: () => [
      { case: "first > same name", title: "same name" },
      { case: "second > same name", title: "same name" },
    ],
  });
  assert.deepEqual(replay.map(entry => entry.tier), ["unknown", "unknown", "change"]);
});

test("classifies a moved historical case using its current file and title", () => {
  const moved = { file: "tests/e2e/example.spec.ts", case: "current title", project: "chromium" };
  const [entry] = replayHistory([{ file: expected.file, cases: ["suite › " + expected.case],
    class: "REAL-PRODUCT", changedPaths: ["src/example.ts"] }], {
    mappings: [{ ...expected, case: "suite > " + expected.case, current: moved }],
    planFor: () => ({ tier: "change", classify: current => {
      assert.deepEqual(current, moved);
      return { kind: "always-on", reason: "core" };
    } }),
    diffFor: () => undefined,
    casesFor: file => file === moved.file ? [moved] : [],
  });
  assert.equal(entry.tier, "change");
  assert.deepEqual(entry.current, moved);
  assert.equal(entry.file, expected.file);
});

test("checks historical tooling retirements against the main merge base and the reviewed head", async t => {
  const head = "reviewed-head", main = "main-tip", base = "main-merge-base";
  const commit = "a".repeat(40);
  const file = "src/verification/gate-tier.test.ts";
  const name = "gate tier > old contract";
  const oldCase = 'describe("gate tier", () => { it("old contract", () => {}); });';
  const otherCase = 'describe("other suite", () => { it("old contract", () => {}); });';
  const row = { head, file, cases: [name], class: "REAL-TOOLING", changedPaths: ["src/example.ts"] };
  const cases = [
    { label: "retired on main", evidence: { commit }, onMain: true },
    { label: "removed from a surviving file", before: oldCase, after: otherCase },
    { label: "removed with its entire file", before: oldCase },
    { label: "still present at HEAD", before: oldCase, after: oldCase, error: /still present at HEAD/ },
    { label: "absent at the merge base", before: otherCase, after: otherCase, error: /absent at the merge base/ },
    { label: "revision outside main history", evidence: { commit }, error: /is not an ancestor of the main merge base/ },
    { label: "already merged", before: oldCase, contained: true, error: /already contained in origin\/main.*commit/ },
  ];
  for (const { label, evidence = { removedBy: "this-change" }, onMain, before, after, contained, error } of cases) {
    await t.test(label, () => {
      const replies = new Map([
        ["rev-parse --verify --quiet origin/main^{commit}", main],
        [`merge-base ${head} ${main}`, base],
        [`merge-base --is-ancestor ${commit}^{commit} ${base}`, onMain ? "" : null],
        [`merge-base --is-ancestor ${head} ${main}`, contained ? "" : null],
        [`ls-tree --full-tree ${base} -- ${file}`, before ? file : ""],
        [`ls-tree --full-tree ${head} -- ${file}`, after ? file : ""],
        [`show ${base}:${file}`, before],
        [`show ${head}:${file}`, after],
      ]);
      const runGit = (...args) => {
        const command = args.join(" ");
        assert.ok(replies.has(command), command);
        const reply = replies.get(command);
        if (reply === null) throw Object.assign(new Error("not an ancestor"), { status: 1 });
        assert.notEqual(reply, undefined, command);
        return reply;
      };
      const retired = { ...evidence, reason: "The old contract was removed" };
      const [entry] = replayHistory([row], {
        mappings: [{ file, case: name, retired }],
        retirementProblem: createRetirementCheck(runGit, head),
        planFor: () => assert.fail("A retirement mapping has no current selection"),
        diffFor: () => undefined,
        casesFor: () => assert.fail("A retirement mapping has no current test"),
      });
      assert.equal(entry.tier, error ? "unknown" : "retired");
      assert.deepEqual(entry.retired, retired);
      if (error) {
        assert.match(entry.reason, error);
        assert.ok(entry.reason.includes(file));
        assert.ok(entry.reason.includes(name));
      } else {
        assert.equal(entry.reason, retired.reason);
      }
      const patch = { id: "01", area: "access", measurement: { verdict: "change" } };
      const assessment = assess([patch], [entry]);
      assert.equal(assessment.accepted, !error);
      if (error) assert.match(assessment.blockers[0], error);
    });
  }
});

test("requires a named current test for a product case despite a retirement mapping", () => {
  const tooling = "src/verification/gate-lanes.test.ts";
  const files = ["application", "domain", "db", "features", "app", "import", "contracts", "identity"]
    .map(directory => `src/${directory}/example.test.ts`).concat("tests/e2e/example.spec.ts", tooling);
  const history = replayHistory(files.map(file => ({ file, cases: [expected.case],
    class: file === tooling ? "REAL-PRODUCT" : "REAL-TOOLING", changedPaths: ["src/example.ts"] })), {
    mappings: files.map(file => ({ file, case: expected.case, retired: {
      commit: "a".repeat(40), reason: "The old contract was removed",
    } })),
    retirementProblem: () => assert.fail("A product case cannot be retired"),
    planFor: () => assert.fail("A retirement mapping has no current selection"),
    diffFor: () => undefined,
    casesFor: () => assert.fail("A retirement mapping has no current test"),
  });
  for (const entry of history) {
    assert.equal(entry.tier, "unknown", entry.file);
    assert.match(entry.reason, /requires a named current test/);
  }
  const patch = { id: "01", area: "access", measurement: { verdict: "change" } };
  assert.equal(assess([patch], history).accepted, false);
  assert.equal(assess([patch], [{ ...history.at(-1), tier: "retired" }]).accepted, false);
});

test("equally named browser tests in different projects cannot supply the same measurement", async () => {
  const target = { file: "tests/e2e/example.spec.ts", case: "renders" };
  const control = { ...target, case: "suite > renders", title: target.case, project: "chromium" };
  const different = { ...control, project: "chromium-alternate" };
  let patched = false;
  const result = await measurePatch(target, {
    now: () => 0,
    runExpected: async () => patched ? fail(different) : pass(control),
    runSelected: async () => fail(different),
    withPatch: async callback => { patched = true; await callback(); },
  });
  assert.equal(result.verdict, "error");
});

test("runs the selected test lanes through the gate entry with the patch paths", async () => {
  const paths = ["src/example.ts", "src/another.ts"];
  const plan = {
    base: "a".repeat(40), head: "b".repeat(40),
    unit: { files: [], coreExcludes: [], groups: [], recovery: false, performance: false },
    browser: { smokeTag: "@smoke", specs: [], wholeSpecs: [], isolated: [] },
  };
  const calls = [];
  const result = await runSelectedTests(async (...args) => {
    calls.push(args);
    return fail(other);
  }, plan, paths);
  assert.deepEqual(calls, [["selected", ["pnpm", "verify:tiered", "--parity-test-lanes"], {
    GATE_BASE: plan.base,
    GATE_HEAD: plan.head,
    SOURCE_REVISION: plan.head,
    GATE_CHANGED_PATHS: paths.join("\n"),
    SOURCE_DIRTY: "true",
    GATE_EXPORT_DIRECTORY: "/parity-output",
    SCOPESIGMA_UNIT_LOG_DIR: "/parity-output/unit-groups",
  }]]);
  assert.deepEqual(result, fail(other));
});
