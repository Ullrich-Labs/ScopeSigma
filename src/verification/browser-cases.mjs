// Playwright's JSON reporter is shared by change selection and parity evidence.
export function browserReportCases(report) {
  const cases = [];
  function visit(suite, parents = [], ownerFile = suite.file) {
    const titles = suite.file === suite.title ? parents : [...parents, suite.title];
    // A spec can register tests whose declarations live in an imported helper.
    for (const spec of suite.specs ?? []) for (const test of spec.tests) {
      const status = test.status === "unexpected" ? "failed"
        : test.status === "expected" && test.results?.at(-1)?.status === "passed" ? "passed" : undefined;
      cases.push({ file: "tests/e2e/" + (ownerFile ?? spec.file), case: [...titles, spec.title].join(" > "), title: spec.title,
        project: test.projectName, tags: spec.tags.map(tag => tag.startsWith("@") ? tag : "@" + tag), status,
        skipped: test.expectedStatus === "skipped" });
    }
    for (const child of suite.suites ?? []) visit(child, titles, ownerFile);
  }
  for (const suite of report.suites) visit(suite);
  return cases;
}

export function browserSmokeInventory(cases) {
  const tests = cases.filter(row => !row.skipped && row.tags.includes("@smoke"))
    .map(row => [row.project, row.file, row.case].join(" › ")).sort();
  return { count: tests.length, tests };
}
