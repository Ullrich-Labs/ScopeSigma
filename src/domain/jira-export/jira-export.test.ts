import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildJiraExport, jiraCsvCell, jiraEpicGroupsInPlay, jiraExportGroupTree, jiraImporterEstimate, jiraImporterTasks, jiraKeyForRequest, jiraKeyProblem, jiraLabel, jiraRunLabel, type JiraExportInput } from "./jira-export";
import { TRIAL_IDS as id, trialThreeInput } from "./trial-fixture";

const fixture = (name: string) => readFileSync(join(__dirname, "fixtures", name), "utf8");
const withItems = (change: (input: JiraExportInput) => void) => { const input = trialThreeInput(); change(input); return input; };
const item = (input: JiraExportInput, itemId: string) => input.items.find(entry => entry.id === itemId)!;
/** The data rows Rovo reads: the CSV block inside the instructions (#753: no separate data file). */
const dataBlock = (instructions: string | null) => instructions?.match(/\n(`{3,})csv\n([\s\S]*)\1\n$/)?.[2] ?? null;
const trialData = () => dataBlock(fixture("trial-3.expected.md"));

describe("Jira export package (ticket #744, approved trial 3)", () => {
  it("produces the Rovo instructions only: no separate data file and no Jira importer (#753)", () => {
    const result = buildJiraExport(trialThreeInput());
    expect(result).not.toHaveProperty("csv");
    expect(result.instructions).not.toMatch(/importer/i);
    expect(dataBlock(result.instructions)!.split("\n")[0]).toBe("Work item ID,Parent,Work type,Summary,Description,Original Estimate,Estimate Hours,Labels,Labels,Labels,Labels,Labels");
  });

  it("reproduces the approved trial-3 Rovo instructions with the data as one CSV block", () => {
    expect(buildJiraExport(trialThreeInput()).instructions).toBe(fixture("trial-3.expected.md"));
  });

  it("reports totals of epics, tasks and exact hours", () => {
    const result = buildJiraExport(trialThreeInput());
    expect(result.refused).toBe(false);
    expect(result.totals).toEqual({ epics: 2, tasks: 5, hours: "53.5" });
    expect(result.notExported).toEqual([]);
  });
});

describe("selection", () => {
  it("never treats the project root group as a ticked group", () => {
    const result = buildJiraExport(withItems(input => { input.selectedGroupIds = [id.root]; }));
    expect(result.rows).toEqual([]);
  });

  it("exports nothing when no group is ticked", () => {
    const result = buildJiraExport(withItems(input => { input.selectedGroupIds = []; }));
    expect(result.rows).toEqual([]);
    expect(result.instructions).toBeNull();
    expect(result.totals).toEqual({ epics: 0, tasks: 0, hours: "0" });
  });

  it("gives a ticked sub-group its own epics, with the group path starting at the ticked group", () => {
    const result = buildJiraExport(withItems(input => { input.selectedGroupIds = [id.sealing]; }));
    expect(result.rows.map(row => [row.workItemId, row.parent, row.workType, row.summary])).toEqual([
      [1, null, "Epic", "Design - Sealing"], [2, null, "Epic", "Build - Sealing"],
      [3, 1, "Task", "Glue unit (Design)"], [4, 2, "Task", "Glue unit (Build)"],
    ]);
    expect(result.rows[2]!.description).toContain("Group: Sealing > Glue unit\n");
  });

  it("counts a ticked group inside another ticked group once, under the outer group", () => {
    const result = buildJiraExport(withItems(input => { input.selectedGroupIds = [id.glueGroup, id.packaging]; }));
    expect(dataBlock(result.instructions)).toBe(trialData());
  });

  it("creates an epic only for phases with an exported task in that group", () => {
    const result = buildJiraExport(withItems(input => { input.selectedGroupIds = [id.packaging]; item(input, id.glue).allocations = [{ phaseId: id.build, hours: "24", metric: "EXPECTED" }]; item(input, id.feeder).allocations = [{ phaseId: id.build, hours: "12", metric: "EXPECTED" }]; }));
    expect(result.rows.filter(row => row.workType === "Epic").map(row => row.summary)).toEqual(["Build - Packaging"]);
  });

  it("lists groups as a tree and counts work packages outside any group", () => {
    const input = trialThreeInput();
    input.items.push({ ...item(input, id.magazine), id: "019ab3f0-2000-7b02-8000-00000000d099", parentId: id.root });
    expect(jiraExportGroupTree(input.items)).toEqual({
      groups: [
        { id: id.packaging, parentId: id.root, title: "Packaging", depth: 0, workPackages: 4 },
        { id: id.sealing, parentId: id.packaging, title: "Sealing", depth: 1, workPackages: 1 },
        { id: id.glueGroup, parentId: id.sealing, title: "Glue unit", depth: 2, workPackages: 1 },
      ],
      ungroupedWorkPackages: 1,
    });
  });
});

describe("tasks and estimates", () => {
  it("splits a three-phase work package into three tasks whose decimal hours add up exactly", () => {
    const testing = { id: "019ab3f0-3000-7c03-8000-0000000000c3", name: "Commissioning" };
    const result = buildJiraExport(withItems(input => {
      input.phases.push(testing);
      item(input, id.glue).expectedEffortHours = "10.000000";
      item(input, id.glue).allocations = [{ phaseId: testing.id, hours: "3.333334", metric: "EXPECTED" }, { phaseId: id.design, hours: "3.333333", metric: "EXPECTED" }, { phaseId: id.build, hours: "3.333333", metric: "EXPECTED" }];
    }));
    const glue = result.rows.filter(row => row.labels.includes(`wpid-${id.glue}`));
    expect(glue.map(row => [row.summary, row.estimateHours, row.originalEstimateSeconds])).toEqual([
      ["Glue unit (Design)", "3.333333", "12000"], ["Glue unit (Build)", "3.333333", "12000"], ["Glue unit (Commissioning)", "3.333334", "12000"],
    ]);
    expect(glue[2]!.description).toBe("Select and integrate the hot-melt glue unit.\n\nGroup: Packaging > Sealing > Glue unit\nPhase: Commissioning\nPart: 3 of 3 (whole work package: 10 h)\nSource: ScopeSigma export");
    expect(result.totals).toEqual({ epics: 3, tasks: 6, hours: "39.5" });
  });

  it("writes the fact lines alone when the work package has no description", () => {
    const result = buildJiraExport(withItems(input => { item(input, id.feeder).description = "  "; }));
    expect(result.rows[2]!.description).toBe("Group: Packaging\nPhase: Design\nSource: ScopeSigma export");
  });

  it("never carries contingency or commercial buffer and gives epics no estimate", () => {
    const result = buildJiraExport(trialThreeInput());
    for (const epic of result.rows.filter(row => row.workType === "Epic")) expect([epic.estimateHours, epic.originalEstimateSeconds]).toEqual(["", ""]);
  });

  it("ignores contingency and commercial buffer hours allocated to phases, so they never reach task hours", () => {
    const result = buildJiraExport(withItems(input => {
      item(input, id.feeder).allocations.push({ phaseId: id.design, hours: "3", metric: "CONTINGENCY" }, { phaseId: id.build, hours: "2", metric: "COMMERCIAL_BUFFER" });
    }));
    expect(result.refused).toBe(false);
    const feeder = result.rows.filter(row => row.labels.includes(`wpid-${id.feeder}`));
    expect(feeder.map(row => [row.summary, row.estimateHours])).toEqual([["Carton feeder design", "12"]]);
    expect(result.totals).toEqual({ epics: 2, tasks: 5, hours: "53.5" });
    expect(dataBlock(result.instructions)).toBe(trialData());
  });

  it("counts only expected-effort allocations against the expected effort", () => {
    const result = buildJiraExport(withItems(input => { item(input, id.magazine).allocations = [{ phaseId: id.build, hours: "8", metric: "CONTINGENCY" }]; }));
    expect(result.refused).toBe(true);
    expect(result.refusals.unallocated).toEqual([expect.objectContaining({ id: id.magazine, expectedHours: "8", allocatedHours: "0" })]);
  });
});

describe("refusals and notices", () => {
  it("refuses while selected expected effort is not fully allocated to phases, listing the work packages", () => {
    const result = buildJiraExport(withItems(input => { item(input, id.glue).allocations = [{ phaseId: id.design, hours: "6", metric: "EXPECTED" }]; }));
    expect(result.refused).toBe(true);
    expect(result.refusals.unallocated).toEqual([{ id: id.glue, title: "Glue unit", path: "Packaging > Sealing > Glue unit", expectedHours: "24", allocatedHours: "6" }]);
    expect(result.instructions).toBeNull();
  });

  it("refuses while a resulting title, phase suffix included, exceeds 255 characters", () => {
    const longTitle = "x".repeat(250);
    const result = buildJiraExport(withItems(input => { item(input, id.glue).title = longTitle; item(input, id.feeder).title = "y".repeat(255); }));
    expect(result.refused).toBe(true);
    expect(result.refusals.titleTooLong.map(entry => [entry.id, entry.length])).toEqual([[id.glue, 259], [id.glue, 258]]);
    expect(result.instructions).toBeNull();
  });

  it("refuses while distinct phases of the export produce the same phase label, listing them", () => {
    const qa = { id: "019ab3f0-3000-7c03-8000-0000000000c4", name: "Test / QA" }, qa2 = { id: "019ab3f0-3000-7c03-8000-0000000000c5", name: "Test QA" };
    const result = buildJiraExport(withItems(input => {
      input.phases.push(qa, qa2);
      item(input, id.glue).allocations = [{ phaseId: qa.id, hours: "12", metric: "EXPECTED" }, { phaseId: qa2.id, hours: "12", metric: "EXPECTED" }];
    }));
    expect(result.refused).toBe(true);
    expect(result.refusals.phaseLabelClash).toEqual([{ label: "phase-Test-QA", phases: ["Test / QA", "Test QA"] }]);
    expect(result.instructions).toBeNull();
  });

  it("refuses two phases with the same name, but not a clashing phase that is not exported", () => {
    const twin = { id: "019ab3f0-3000-7c03-8000-0000000000c6", name: "design" };
    const unused = buildJiraExport(withItems(input => { input.phases.push(twin); }));
    expect(unused.refused).toBe(false);
    const used = buildJiraExport(withItems(input => { input.phases.push(twin); item(input, id.magazine).allocations = [{ phaseId: twin.id, hours: "8", metric: "EXPECTED" }]; }));
    expect(used.refusals.phaseLabelClash).toEqual([{ label: "phase-Design", phases: ["Design", "design"] }]);
  });

  it("leaves out work packages without an estimate or with zero expected effort and lists them", () => {
    const result = buildJiraExport(withItems(input => { item(input, id.printer).expectedEffortHours = null; item(input, id.printer).allocations = []; item(input, id.magazine).expectedEffortHours = "0.000000"; }));
    expect(result.refused).toBe(false);
    expect(result.notExported.map(entry => entry.title)).toEqual(["Label printer integration", "Carton magazine"]);
    expect(result.totals).toEqual({ epics: 2, tasks: 3, hours: "36" });
  });
});

describe("labels and CSV safety", () => {
  it("turns tags, discipline and phase into Jira labels deterministically", () => {
    expect(jiraLabel("Motion Control")).toBe("Motion-Control");
    expect(jiraLabel("  R&D / Test,  Bench ")).toBe("R-D-Test-Bench");
    expect(jiraLabel("Prüfstand_2.0")).toBe("Prüfstand_2.0");
    expect(jiraLabel("=cmd")).toBe("cmd");
    expect(jiraLabel("!!!")).toBe("");
  });

  it("names the run label after the UTC export time", () => {
    expect(jiraRunLabel(new Date("2026-01-02T03:04:05.678Z"))).toBe("wpexport-20260102T030405Z");
  });

  it("drops empty and duplicate labels", () => {
    const result = buildJiraExport(withItems(input => { item(input, id.feeder).tags = ["Safety", "safety!", "Safety", "%%"]; }));
    expect(result.rows[2]!.labels).toEqual(["Safety", "safety", "discipline-Mechanical", "phase-Design", `wpid-${id.feeder}`, "wpexport-20261128T121100Z"]);
  });

  it("quotes per RFC 4180 and neutralises cells a spreadsheet would read as a formula", () => {
    expect(jiraCsvCell("plain")).toBe("plain");
    expect(jiraCsvCell('Cable "A", 3 m')).toBe('"Cable ""A"", 3 m"');
    expect(jiraCsvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(jiraCsvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(jiraCsvCell(" +1, ok")).toBe(`"' +1, ok"`);
  });

  it("neutralises a formula-like title and description in the data file", () => {
    const result = buildJiraExport(withItems(input => { item(input, id.magazine).title = "=1+1"; item(input, id.magazine).description = "-carton"; }));
    expect(dataBlock(result.instructions)).toContain("\n7,2,Task,'=1+1,\"'-carton\n");
  });

  it("tells Rovo to leave out the single apostrophe added for spreadsheet safety", () => {
    expect(buildJiraExport(trialThreeInput()).instructions).toContain("- A \`Summary\` or \`Description\` that starts with a single \`'\` before \`=\`, \`+\`, \`-\`, \`@\` or a space: leave out that one \`'\`; it was added only for spreadsheet safety.\n");
  });

  it("keeps the CSV block intact when a text contains backticks", () => {
    const result = buildJiraExport(withItems(input => { item(input, id.magazine).description = "Use ```code``` here"; }));
    expect(result.instructions).toContain("\n````csv\n");
    expect(result.instructions!.trimEnd().endsWith("\n````")).toBe(true);
  });
});

describe("export modes and issue type (#745)", () => {
  const feederGroup = "019ab3f0-1000-7a01-8000-00000000a007";
  const existing = (change: (input: JiraExportInput) => void = () => {}) => withItems(input => {
    input.mode = "existing-epics"; input.epicKeys = { [id.packaging]: "DEMO-12" }; change(input);
  });
  /** Moves the carton feeder into its own group "Feeder", a sibling of Sealing. */
  const withFeederGroup = (input: JiraExportInput) => {
    input.items.push({ ...item(input, id.sealing), id: feederGroup, title: "Feeder", sortOrder: 0 });
    item(input, id.feeder).parentId = feederGroup;
  };

  it("existing epics: every task of the ticked group gets that key as its parent and no epic rows are produced", () => {
    const result = buildJiraExport(existing(input => { input.issueType = "Story"; }));
    expect(result.instructions).toBe(fixture("existing-epics-story.expected.md"));
    expect(result.rows.map(row => [row.parent, row.workType, row.summary])).toEqual([
      ["DEMO-12", "Story", "Carton feeder design"], ["DEMO-12", "Story", "Glue unit (Design)"], ["DEMO-12", "Story", "Glue unit (Build)"],
      ["DEMO-12", "Story", "Label printer integration"], ["DEMO-12", "Story", "Carton magazine"],
    ]);
    expect(result.totals).toEqual({ epics: 0, tasks: 5, hours: "53.5" });
    // The phase stays visible as label and in the description.
    expect(result.rows[2]!.labels).toContain("phase-Build");
    expect(result.rows[2]!.description).toContain("\nPhase: Build\n");
  });

  it("existing epics: one key per ticked group, written in capitals, Task by default", () => {
    const result = buildJiraExport(existing(input => {
      withFeederGroup(input);
      input.selectedGroupIds = [id.sealing, feederGroup];
      input.epicKeys = { [id.sealing]: " abc-7 ", [feederGroup]: "XY_2-30" };
    }));
    expect(result.refused).toBe(false);
    expect(result.rows.map(row => [row.parent, row.workType, row.summary])).toEqual([
      ["XY_2-30", "Task", "Carton feeder design"], ["ABC-7", "Task", "Glue unit (Design)"], ["ABC-7", "Task", "Glue unit (Build)"],
    ]);
    expect(result.instructions).toContain("check that each of these keys is an existing epic in the space: XY_2-30, ABC-7.\n");
    expect(result.instructions).toContain("- Tasks created: <n>. The file holds 3 tasks under 2 existing epics and no new epics.\n");
    expect(result.instructions).toContain("Never create a task without its parent.");
  });

  it("existing epics: a missing or malformed key refuses the export and names the group", () => {
    const result = buildJiraExport(existing(input => {
      withFeederGroup(input);
      input.selectedGroupIds = [id.sealing, feederGroup];
      input.epicKeys = { [id.sealing]: "ABC 7" };
    }));
    expect(result.refused).toBe(true);
    expect(result.instructions).toBeNull();
    expect(result.refusals.epicKeys).toEqual([
      { id: feederGroup, title: "Feeder", key: "", problem: "missing" },
      { id: id.sealing, title: "Sealing", key: "ABC 7", problem: "malformed" },
    ]);
  });

  it("existing epics: reports only the epics that receive a task, though every ticked group needs a key", () => {
    const result = buildJiraExport(existing(input => {
      withFeederGroup(input);
      input.selectedGroupIds = [id.sealing, feederGroup];
      input.epicKeys = { [id.sealing]: "ABC-7", [feederGroup]: "ABC-8" };
      item(input, id.feeder).expectedEffortHours = null; item(input, id.feeder).allocations = [];
    }));
    expect(result.refused).toBe(false);
    expect(result.existingEpics).toEqual(["ABC-7"]);
    expect(result.rows.map(row => row.parent)).toEqual(["ABC-7", "ABC-7"]);
    expect(result.instructions).toContain("check that each of these keys is an existing epic in the space: ABC-7.\n");
    expect(result.instructions).toContain("The file holds 2 tasks under 1 existing epic and no new epics.\n");
    const missing = buildJiraExport(existing(input => {
      withFeederGroup(input);
      input.selectedGroupIds = [id.sealing, feederGroup];
      input.epicKeys = { [id.sealing]: "ABC-7" };
      item(input, id.feeder).expectedEffortHours = null; item(input, id.feeder).allocations = [];
    }));
    expect(missing.refusals.epicKeys.map(entry => entry.title)).toEqual(["Feeder"]);
  });

  it("reports a key over 100 characters as malformed, not as a request error", () => {
    const longest = `AB-${"1".repeat(97)}`;
    expect(longest).toHaveLength(100);
    expect(jiraKeyProblem(longest)).toBeNull();
    expect(jiraKeyProblem(`${longest}1`)).toBe("malformed");
    const result = buildJiraExport(existing(input => { input.epicKeys = { [id.packaging]: `${longest}1` }; }));
    expect(result.refusals.epicKeys).toEqual([expect.objectContaining({ id: id.packaging, problem: "malformed" })]);
  });

  it("never turns an overlong malformed key into a valid one for the request (#745 review)", () => {
    const sneaky = `ABC-1${" ".repeat(96)}X`;
    expect(jiraKeyProblem(sneaky)).toBe("malformed");
    expect(jiraKeyProblem(jiraKeyForRequest(sneaky))).toBe("malformed");
    expect(jiraKeyForRequest(sneaky).length).toBe(101);
    for (const value of [" abc-12 ", `AB-${"1".repeat(97)}`, `AB-${"1".repeat(98)}`, `ABC-1${" ".repeat(200)}`, "ABC 1", "", `X${"-1".repeat(80)}`])
      expect(jiraKeyProblem(jiraKeyForRequest(value)) === null).toBe(jiraKeyProblem(value) === null);
    const result = buildJiraExport(existing(input => { input.epicKeys = { [id.packaging]: jiraKeyForRequest(sneaky) }; }));
    expect(result.refusals.epicKeys).toEqual([expect.objectContaining({ problem: "malformed" })]);
    expect(result.instructions).toBeNull();
  });

  it("recognises Jira keys", () => {
    for (const key of ["ABC-123", "AB-1", "A1-2", "AB_9-10", " abc-12 "]) expect(jiraKeyProblem(key)).toBeNull();
    for (const key of ["", "   ", undefined]) expect(jiraKeyProblem(key)).toBe("missing");
    for (const key of ["ABC", "123", "ABC-", "ABC-0", "1AB-2", "ABC-12a", "AB C-1", "ABC_12", "https://x.atlassian.net/browse/ABC-1"]) expect(jiraKeyProblem(key)).toBe("malformed");
  });

  it("refuses a one-letter space key: Jira space keys have at least two characters (#797)", () => {
    for (const key of ["A-1", "a-12", " Z-9 "]) expect(jiraKeyProblem(key)).toBe("malformed");
    const result = buildJiraExport(existing(input => { input.epicKeys = { [id.packaging]: "A-1" }; }));
    expect(result.refusals.epicKeys).toEqual([expect.objectContaining({ id: id.packaging, problem: "malformed" })]);
    expect(result.instructions).toBeNull();
    const ref = (group: string, phase: string) => `${group}/${phase}`;
    const tasks = jiraImporterTasks(buildJiraExport(trialThreeInput()).importer, { [ref(id.packaging, id.design)]: "PLAY-134", [ref(id.packaging, id.build)]: "P-135" });
    expect(tasks.tasksCsv).toBeNull();
    expect(tasks.epics.map(epic => epic.problem)).toEqual([null, "malformed"]);
  });

  it("epics only: the phase epics and no tasks, and long task titles do not matter", () => {
    const result = buildJiraExport(withItems(input => { input.mode = "epics-only"; input.issueType = "Story"; }));
    expect(result.instructions).toBe(fixture("epics-only.expected.md"));
    expect(result.rows.map(row => row.workType)).toEqual(["Epic", "Epic"]);
    expect(result.totals).toEqual({ epics: 2, tasks: 0, hours: "0" });
    const long = buildJiraExport(withItems(input => { input.mode = "epics-only"; item(input, id.glue).title = "x".repeat(255); }));
    expect(long.refused).toBe(false);
  });

  it("epics only: refused while selected expected effort is not fully allocated, because epics follow the phases below them", () => {
    const result = buildJiraExport(withItems(input => { input.mode = "epics-only"; item(input, id.glue).allocations = [{ phaseId: id.design, hours: "6", metric: "EXPECTED" }]; }));
    expect(result.refused).toBe(true);
    expect(result.refusals.unallocated.map(entry => entry.id)).toEqual([id.glue]);
    expect(result.instructions).toBeNull();
  });

  it("Story: written for every work-package row, epics stay epics, the skip-not-substitute rule stays", () => {
    const result = buildJiraExport(withItems(input => { input.issueType = "Story"; }));
    expect(result.instructions).toBe(fixture("epics-and-tasks-story.expected.md"));
    expect(result.rows.map(row => row.workType)).toEqual(["Epic", "Epic", "Story", "Story", "Story", "Story", "Story"]);
    expect(result.instructions).toContain("If the space does not have that type,\n  skip the row; never substitute another type.");
    expect(result.instructions).toContain("Never create a story without its parent.");
    expect(result.instructions).not.toContain("Never create a task without its parent.");
  });
});

describe("importer route: epics file, then tasks file with epic keys (#757)", () => {
  const ref = (group: string, phase: string) => `${group}/${phase}`;
  const keys = { [ref(id.packaging, id.design)]: "play-134", [ref(id.packaging, id.build)]: "PLAY-135" };

  it("writes the epics file without Parent and lists the epics whose keys the tasks file needs", () => {
    const { importer } = buildJiraExport(trialThreeInput());
    expect(importer.epics).toEqual([{ ref: ref(id.packaging, id.design), summary: "Design - Packaging" }, { ref: ref(id.packaging, id.build), summary: "Build - Packaging" }]);
    expect(importer.epicsCsv).toBe(fixture("importer-epics.expected.csv"));
    expect(importer.epicsCsv!.split("\n")[0]).toBe("Work type,Summary,Description,Labels,Labels,Labels");
    expect(jiraImporterTasks(importer, {})).toEqual({ epics: [
      { ref: ref(id.packaging, id.design), summary: "Design - Packaging", row: 1, groupLabel: `grpid-${id.packaging}`, sameName: [], key: "", problem: "missing" },
      { ref: ref(id.packaging, id.build), summary: "Build - Packaging", row: 2, groupLabel: `grpid-${id.packaging}`, sameName: [], key: "", problem: "missing" },
    ], tasksCsv: null });
  });

  it("writes the tasks file with each epic's Jira key as Parent and Original Estimate as hours x 216000", () => {
    const tasks = jiraImporterTasks(buildJiraExport(trialThreeInput()).importer, keys);
    expect(tasks.epics.map(epic => [epic.key, epic.problem])).toEqual([["PLAY-134", null], ["PLAY-135", null]]);
    expect(tasks.tasksCsv).toBe(fixture("importer-tasks.expected.csv"));
    const records = tasks.tasksCsv!.split("\n").filter(line => /^PLAY-/.test(line)).map(line => line.split(",").slice(0, 2));
    expect(records).toEqual([["PLAY-134", "Task"], ["PLAY-134", "Task"], ["PLAY-135", "Task"], ["PLAY-135", "Task"], ["PLAY-135", "Task"]]);
    // No row numbers and no issue ids: the importer cannot link by them (#753 test).
    expect(tasks.tasksCsv).not.toMatch(/Work item ID|Issue id/i);
  });

  it("converts hours exactly: 1.5 h → 324000, 2 h → 432000, 9.5 h → 2052000, a third of an hour rounds half-up", () => {
    expect(["1.5", "2", "9.5", "0.333333", "0.0000025", "12.25"].map(jiraImporterEstimate)).toEqual(["324000", "432000", "2052000", "72000", "1", "2646000"]);
  });

  it("leaves Original Estimate empty for an allocation that rounds to 0, so Jira sets no estimate of 0 (#797)", () => {
    expect(["0", "0.000001", "0.000002"].map(jiraImporterEstimate)).toEqual(["", "", ""]);
    const result = buildJiraExport(withItems(input => {
      item(input, id.glue).expectedEffortHours = "24.000002";
      item(input, id.glue).allocations = [{ phaseId: id.design, hours: "0.000002", metric: "EXPECTED" }, { phaseId: id.build, hours: "24", metric: "EXPECTED" }];
    }));
    expect(result.importer.taskRows.map(row => row.estimateHours)).toContain("0.000002");
    const tasksCsv = jiraImporterTasks(result.importer, keys).tasksCsv!;
    // The estimate cell follows the quoted description: empty for the 0.000002 h part, hours x 216000 for the other part.
    expect(tasksCsv).toContain("Part: 1 of 2 (whole work package: 24.000002 h)\nSource: ScopeSigma export\",,");
    expect(tasksCsv).toContain("Part: 2 of 2 (whole work package: 24.000002 h)\nSource: ScopeSigma export\",5184000,");
  });

  it("keeps the tasks file back until every epic has a valid-looking key, naming the epic that lacks one", () => {
    const tasks = jiraImporterTasks(buildJiraExport(trialThreeInput()).importer, { [ref(id.packaging, id.design)]: "PLAY-134", [ref(id.packaging, id.build)]: "PLAY 135" });
    expect(tasks.tasksCsv).toBeNull();
    expect(tasks.epics.filter(epic => epic.problem)).toEqual([{ ref: ref(id.packaging, id.build), summary: "Build - Packaging", row: 2, groupLabel: `grpid-${id.packaging}`,
      sameName: [], key: "PLAY 135", problem: "malformed" }]);
  });

  it("checks each typed key in full: an overlong value starting with a valid key keeps the tasks file back", () => {
    const tasks = jiraImporterTasks(buildJiraExport(trialThreeInput()).importer, { ...keys, [ref(id.packaging, id.build)]: `PLAY-135${" ".repeat(96)}X` });
    expect(tasks.tasksCsv).toBeNull();
    expect(tasks.epics.find(epic => epic.ref === ref(id.packaging, id.build))!.problem).toBe("malformed");
  });

  it("makes the tasks file from the package it was given, whatever the project looks like later", () => {
    const first = buildJiraExport(trialThreeInput()).importer;
    // A colleague changes an estimate and adds work after the epics file was downloaded.
    const later = buildJiraExport(withItems(input => {
      item(input, id.magazine).expectedEffortHours = "20"; item(input, id.magazine).allocations = [{ phaseId: id.build, hours: "20", metric: "EXPECTED" }];
      input.items.push({ ...item(input, id.feeder), id: "019ab3f0-2000-7b02-8000-00000000d099", title: "Added later", sortOrder: 9 });
    })).importer;
    expect(jiraImporterTasks(later, keys).tasksCsv).not.toBe(fixture("importer-tasks.expected.csv"));
    expect(jiraImporterTasks(first, keys).tasksCsv).toBe(fixture("importer-tasks.expected.csv"));
  });

  it("uses the same labels, run label and descriptions as the Rovo package", () => {
    const result = buildJiraExport(trialThreeInput());
    const tasksCsv = jiraImporterTasks(result.importer, keys).tasksCsv!;
    for (const row of result.rows) expect(row.workType === "Epic" ? result.importer.epicsCsv! : tasksCsv).toContain(row.labels.join(","));
    expect(tasksCsv).toContain("wpexport-20261128T121100Z");
  });

  it("follows the mode: existing epics give a tasks file only, epics only an epics file only", () => {
    const existing = buildJiraExport(withItems(input => { input.mode = "existing-epics"; input.issueType = "Story"; input.epicKeys = { [id.packaging]: "PLAY-9" }; })).importer;
    expect(existing.epics).toEqual([]);
    expect(existing.epicsCsv).toBeNull();
    expect(jiraImporterTasks(existing, {}).tasksCsv!.match(/^PLAY-9,Story,/gm)).toHaveLength(5);
    const epicsOnly = buildJiraExport(withItems(input => { input.mode = "epics-only"; })).importer;
    expect(epicsOnly.epicsCsv).toBe(fixture("importer-epics.expected.csv"));
    expect(epicsOnly.taskRows).toEqual([]);
    expect(jiraImporterTasks(epicsOnly, {}).tasksCsv).toBeNull();
  });

  it("produces no file while the export is refused", () => {
    const { importer } = buildJiraExport(withItems(input => { item(input, id.glue).allocations = [{ phaseId: id.design, hours: "6", metric: "EXPECTED" }]; }));
    expect(importer).toEqual({ epics: [], epicsCsv: null, taskRows: [] });
  });
});

describe("importer route: wrong keys are blocked (#785)", () => {
  const ref = (group: string, phase: string) => `${group}/${phase}`;
  const twin = "019ab3f0-1000-7a01-8000-00000000a099", twinWp = "019ab3f0-2000-7b02-8000-00000000d099";
  // A second top-level group also named "Packaging", ticked with the first: its epics get the same names.
  const twins = () => buildJiraExport(withItems(input => {
    input.items.push({ ...item(input, id.packaging), id: twin, sortOrder: 2 },
      { ...item(input, id.magazine), id: twinWp, parentId: twin, title: "Twin magazine" });
    input.selectedGroupIds = [id.packaging, twin];
  })).importer;

  it("keeps epics with the same name apart: own reference, row and group label, and the key goes to the right parent", () => {
    const pkg = twins();
    const { epics } = jiraImporterTasks(pkg, {});
    expect(epics.map(epic => [epic.ref, epic.summary, epic.row, epic.groupLabel, epic.sameName])).toEqual([
      [ref(id.packaging, id.design), "Design - Packaging", 1, `grpid-${id.packaging}`, []],
      [ref(id.packaging, id.build), "Build - Packaging", 2, `grpid-${id.packaging}`, [3]],
      [ref(twin, id.build), "Build - Packaging", 3, `grpid-${twin}`, [2]],
    ]);
    const tasks = jiraImporterTasks(pkg, { [ref(id.packaging, id.design)]: "PLAY-1", [ref(id.packaging, id.build)]: "PLAY-2", [ref(twin, id.build)]: "PLAY-3" });
    const parents = tasks.tasksCsv!.split("\n").filter(line => /^PLAY-/.test(line)).map(line => [line.split(",")[0], line.split(",")[2]]);
    expect(parents).toContainEqual(["PLAY-3", "Twin magazine"]);
    expect(parents).toContainEqual(["PLAY-2", "Carton magazine"]);
    expect(parents.filter(([parent]) => parent === "PLAY-3")).toHaveLength(1);
  });

  it("refuses the same key typed for two epics, in any spelling, and keeps the tasks file back", () => {
    const tasks = jiraImporterTasks(buildJiraExport(trialThreeInput()).importer, { [ref(id.packaging, id.design)]: "PLAY-134", [ref(id.packaging, id.build)]: " play-134 " });
    expect(tasks.tasksCsv).toBeNull();
    expect(tasks.epics.map(epic => epic.problem)).toEqual(["duplicate", "duplicate"]);
    // A missing or malformed key on one side is reported as such; the other key is then not a duplicate.
    const partial = jiraImporterTasks(buildJiraExport(trialThreeInput()).importer, { [ref(id.packaging, id.design)]: "PLAY-134", [ref(id.packaging, id.build)]: "PLAY 134" });
    expect(partial.epics.map(epic => epic.problem)).toEqual([null, "malformed"]);
  });
});

describe("Export and Epic ticks (#1040, D-224)", () => {
  const summaries = (input: JiraExportInput) => buildJiraExport(input).rows.map(row => [row.workType, row.summary, row.parent]);

  it("puts a work package under the nearest Epic group above it; a nested Epic group takes its own work packages", () => {
    const result = buildJiraExport(withItems(input => { input.epicGroupIds = [id.packaging, id.sealing]; }));
    expect(result.rows.map(row => [row.workItemId, row.parent, row.workType, row.summary])).toEqual([
      [1, null, "Epic", "Design - Packaging"], [2, null, "Epic", "Build - Packaging"],
      [3, null, "Epic", "Design - Sealing"], [4, null, "Epic", "Build - Sealing"],
      [5, 1, "Task", "Carton feeder design"], [6, 3, "Task", "Glue unit (Design)"], [7, 4, "Task", "Glue unit (Build)"],
      [8, 2, "Task", "Label printer integration"], [9, 2, "Task", "Carton magazine"],
    ]);
    // The group path still starts at the exported group.
    expect(result.rows[5]!.description).toContain("Group: Packaging > Sealing > Glue unit\n");
    expect(result.notExported).toEqual([]);
  });

  it("lists work packages without an Epic group above them as not exported, with the reason, and leaves them out of the totals", () => {
    const result = buildJiraExport(withItems(input => { input.epicGroupIds = [id.sealing]; }));
    expect(result.rows.map(row => row.summary)).toEqual(["Design - Sealing", "Build - Sealing", "Glue unit (Design)", "Glue unit (Build)"]);
    expect(result.notExported).toEqual([
      { id: id.feeder, title: "Carton feeder design", path: "Packaging", reason: "no-epic" },
      { id: id.printer, title: "Label printer integration", path: "Packaging", reason: "no-epic" },
      { id: id.magazine, title: "Carton magazine", path: "Packaging", reason: "no-epic" },
    ]);
    expect(result.totals).toEqual({ epics: 2, tasks: 2, hours: "24" });
  });

  it("does not refuse for unallocated effort of a work package that is not exported for lack of an epic", () => {
    const result = buildJiraExport(withItems(input => { input.epicGroupIds = [id.sealing]; item(input, id.feeder).allocations = []; }));
    expect(result.refused).toBe(false);
    expect(result.notExported.map(entry => [entry.title, entry.reason])).toContainEqual(["Carton feeder design", "no-epic"]);
  });

  it("uses an Epic group above the exported group", () => {
    const result = buildJiraExport(withItems(input => { input.selectedGroupIds = [id.glueGroup]; input.epicGroupIds = [id.packaging]; }));
    expect(result.rows.map(row => [row.workType, row.summary, row.parent])).toEqual([
      ["Epic", "Design - Packaging", null], ["Epic", "Build - Packaging", null], ["Task", "Glue unit (Design)", 1], ["Task", "Glue unit (Build)", 2],
    ]);
    expect(result.rows[2]!.description).toContain("Group: Glue unit\n");
  });

  it("marks a work package without an estimate as no estimate, not as no epic", () => {
    const result = buildJiraExport(withItems(input => { item(input, id.magazine).expectedEffortHours = null; }));
    expect(result.notExported).toEqual([{ id: id.magazine, title: "Carton magazine", path: "Packaging", reason: "no-estimate" }]);
  });

  it("reproduces the earlier package exactly when the Epic groups are the outermost exported groups (default and explicit)", () => {
    expect(buildJiraExport(trialThreeInput()).instructions).toBe(fixture("trial-3.expected.md"));
    expect(buildJiraExport(withItems(input => { input.epicGroupIds = [id.packaging]; })).instructions).toBe(fixture("trial-3.expected.md"));
    // An inner ticked group stays inside the outer one, as before.
    expect(dataBlock(buildJiraExport(withItems(input => { input.selectedGroupIds = [id.glueGroup, id.packaging]; input.epicGroupIds = [id.packaging]; })).instructions)).toBe(trialData());
    for (const mode of ["existing-epics", "epics-only"] as const) {
      const keys = { [id.packaging]: "ABC-1" };
      expect(buildJiraExport(withItems(input => { input.mode = mode; input.epicKeys = keys; input.epicGroupIds = [id.packaging]; })))
        .toEqual(buildJiraExport(withItems(input => { input.mode = mode; input.epicKeys = keys; })));
    }
  });

  it("existing epics: asks one key per Epic group and attaches each task to the key of its nearest Epic group", () => {
    const missing = buildJiraExport(withItems(input => { input.mode = "existing-epics"; input.epicGroupIds = [id.packaging, id.sealing]; input.epicKeys = { [id.packaging]: "ABC-1" }; }));
    expect(missing.refusals.epicKeys).toEqual([{ id: id.sealing, title: "Sealing", key: "", problem: "missing" }]);
    const result = buildJiraExport(withItems(input => { input.mode = "existing-epics"; input.epicGroupIds = [id.packaging, id.sealing]; input.epicKeys = { [id.packaging]: "ABC-1", [id.sealing]: "abc-2" }; }));
    expect(result.rows.map(row => [row.summary, row.parent])).toEqual([
      ["Carton feeder design", "ABC-1"], ["Glue unit (Design)", "ABC-2"], ["Glue unit (Build)", "ABC-2"], ["Label printer integration", "ABC-1"], ["Carton magazine", "ABC-1"],
    ]);
    expect(result.existingEpics).toEqual(["ABC-1", "ABC-2"]);
    // An Epic group outside the export and above no exported group needs no key.
    const other = buildJiraExport(withItems(input => { input.mode = "existing-epics"; input.selectedGroupIds = [id.sealing]; input.epicGroupIds = [id.sealing, id.glueGroup]; input.epicKeys = { [id.sealing]: "ABC-1", [id.glueGroup]: "ABC-3" }; }));
    expect(other.rows.map(row => row.parent)).toEqual(["ABC-3", "ABC-3"]);
    expect(buildJiraExport(withItems(input => { input.mode = "existing-epics"; input.selectedGroupIds = [id.glueGroup]; input.epicGroupIds = [id.glueGroup, id.feeder]; input.epicKeys = { [id.glueGroup]: "ABC-3" }; })).refused).toBe(false);
  });

  it("epics only: one epic per Epic group and phase with work below it", () => {
    expect(summaries(withItems(input => { input.mode = "epics-only"; input.epicGroupIds = [id.packaging, id.sealing]; }))).toEqual([
      ["Epic", "Design - Packaging", null], ["Epic", "Build - Packaging", null], ["Epic", "Design - Sealing", null], ["Epic", "Build - Sealing", null],
    ]);
  });

  it("leaves out an Epic group without exported work below it", () => {
    expect(summaries(withItems(input => { input.selectedGroupIds = [id.sealing]; input.epicGroupIds = [id.sealing, id.packaging]; })).filter(([type]) => type === "Epic"))
      .toEqual([["Epic", "Design - Sealing", null], ["Epic", "Build - Sealing", null]]);
  });

  it("names the Epic groups that need an existing epic key: inside the export, or the nearest one above an exported group", () => {
    const groups = jiraExportGroupTree(trialThreeInput().items).groups;
    expect(jiraEpicGroupsInPlay(groups, new Set([id.packaging]), new Set([id.packaging, id.glueGroup]))).toEqual([id.packaging, id.glueGroup]);
    expect(jiraEpicGroupsInPlay(groups, new Set([id.glueGroup]), new Set([id.packaging, id.sealing]))).toEqual([id.sealing]);
    expect(jiraEpicGroupsInPlay(groups, new Set([id.sealing]), new Set([id.packaging, id.sealing]))).toEqual([id.sealing]);
    expect(jiraEpicGroupsInPlay(groups, new Set(), new Set([id.packaging]))).toEqual([]);
  });
});
