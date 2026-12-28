// N4 property/fuzz tests for the project transfer file reader (Import project and Refresh).
// Every input must yield a plan without errors or documented E-code refusals; never an
// exception, an unbounded run, or a plan built from silently coerced values (invariant 23).
import { describe, expect, it } from "vitest";
import { PROJECT_TRANSFER_LIMITS, type ProjectTransferDocument, type TransferWorkPackage } from "@/contracts/project-transfer";
import { transferFingerprint } from "@/application/project-import-service";
import { refreshPresentationNames } from "@/application/project-refresh-presentation";
import { refreshIssueLimit } from "@/domain/project-refresh/plan";
import { mutateText, seededRandom, type SeededRandom } from "@/shared/testing/seeded-random";
import { analyzeProjectTransfer, type TransferAnalysis } from "./analyze";
import { transferFixture, transferWorkPackage } from "./fixtures";

const PER_CALL_MS = 5_000;

function richFixture(): ProjectTransferDocument {
  const doc = transferFixture();
  const work = doc.scope!.children![0] as TransferWorkPackage;
  work.tags = doc.tags; work.dimensionValues = [{ dimension: "machine", value: "a" }];
  work.resources = [{ resourceType: "PLC", phase: "design", percent: "125" }];
  doc.phases![0]!.startDate = "2026-01-05"; doc.phases![0]!.finishDate = "2026-02-05"; doc.phases![0]!.workingDurationMinutes = "480";
  doc.phases![1]!.children = [{ ref: "test-sub", name: "Sub test" }];
  doc.reviewNotes = { assumptions: ["One"], openQuestions: [], sources: ["Spec"] };
  doc.source = { kind: "EXPORT", application: "ScopeSigma", changeSequence: 3, exportedAt: "2026-01-01T00:00:00.000Z" };
  doc.scope!.children!.push({ ref: "legacy", type: "WORK_PACKAGE", title: "Legacy", estimate: { model: "legacy_psp",
    inputs: { workPackageType: "Robot task", sizeOrDirectHours: "M", novelty: "1", commercialMode: "FIXED", commercialBufferRate: "0.2" },
    phaseAllocation: { mode: "PERCENT", rows: [{ phase: "design", value: "40" }, { phase: "test-sub", value: "60" }] } } });
  return doc;
}

/** Shared invariants of every analysis, run for import and refresh options. */
function analyzeChecked(content: string, options: Parameters<typeof analyzeProjectTransfer>[2] = {}): TransferAnalysis {
  const started = performance.now();
  let result: TransferAnalysis | undefined;
  expect(() => { result = analyzeProjectTransfer(content, "fuzz-sha", options); }).not.toThrow();
  expect(performance.now() - started).toBeLessThan(PER_CALL_MS);
  const analysis = result!;
  for (const issue of analysis.errors) expect(issue.rule).toMatch(/^E\d+$/);
  for (const issue of analysis.warnings) expect(issue.rule).toMatch(/^W\d+$/);
  if (analysis.plan) expect(analysis.errors).toEqual([]);
  if (options.projectIdentity !== "refresh") {
    // A file without errors always has a plan (no silent drop) and a fingerprint.
    if (!analysis.errors.length) expect(analysis.plan).not.toBeNull();
    expect(transferFingerprint(analysis)).toMatch(/^[a-f0-9]{64}$/);
  }
  return analysis;
}

function checkAll(content: string) {
  const imported = analyzeChecked(content, { existingCodes: ["OTHER"] });
  analyzeChecked(content, { estimates: "none", projectIdentity: "refresh", maxIssues: 30_500 });
  // The refresh service feeds unvalidated parsed JSON to these two helpers.
  let raw: unknown;
  try { raw = JSON.parse(content); } catch { raw = undefined; }
  expect(() => refreshIssueLimit(raw)).not.toThrow();
  const base = transferFixture();
  expect(() => refreshPresentationNames(base, base, raw)).not.toThrow();
  return imported;
}

const weirdValues: unknown[] = [
  null, true, false, 0, -0, 1, -1, 1.5, 1e308, -1e308, 5e-324, Number.MAX_SAFE_INTEGER + 2, "", " ", " x", "x ", "\t", "\u00a0x",
  "1,5", "1'000", "1 000", "1.000,5", "1e3", "1E-3", "-1", "+1", ".5", "5.", "0x10", "0b11", "NaN", "Infinity", "-Infinity",
  "١٢", "１２", "12%", "1.0000001", "9999999999999", "\u0000", "\ufeff10", "x".repeat(5000), [], {}, [[[]]], { a: { b: [1] } },
  [null], ["x"], { ref: "x" }, "__proto__", "constructor", "0000-01-01", "2026-02-30", "9999-12-31", "2026-1-1",
];

function paths(value: unknown, prefix: (string | number)[] = [], result: (string | number)[][] = []) {
  result.push(prefix);
  if (Array.isArray(value)) value.forEach((item, i) => paths(item, [...prefix, i], result));
  else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) paths(item, [...prefix, key], result);
  return result;
}

function replaceAt(document: unknown, path: (string | number)[], replacement: unknown, random: SeededRandom): unknown {
  if (!path.length) return replacement;
  const copy = structuredClone(document) as Record<string | number, unknown>;
  let cursor = copy;
  for (const part of path.slice(0, -1)) {
    const next = cursor[part];
    if (!next || typeof next !== "object") return copy; // An earlier replacement removed this path.
    cursor = next as Record<string | number, unknown>;
  }
  const last = path.at(-1)!;
  if (random.bool(0.15) && !Array.isArray(cursor)) delete cursor[last];
  else cursor[last] = replacement;
  return copy;
}

const jsonAlphabet = ["{", "}", "[", "]", '"', "\\", ":", ",", "0", "-", "e", "E", ".", "1", "\u0000", "\ud800", "\udc00", "\ufeff", "x", " ", "\n", "null", "\\u0000", "\\ud800", "\\u0061", "NaN", "Infinity", "1e999", "-0"];

describe("project transfer reader fuzz (N4)", { timeout: 30_000 }, () => {
  it("accepts the unmodified rich fixture (sanity)", () => {
    const analysis = checkAll(JSON.stringify(richFixture()));
    expect(analysis.errors).toEqual([]);
    expect(analysis.plan!.items).toHaveLength(3);
  });

  it("refuses wrong top-level types, empty input and BOM-prefixed files with E1", () => {
    const valid = JSON.stringify(transferFixture());
    for (const content of ["", " ", "null", "true", "0", "-0", '"text"', "[]", "[{}]", "\ufeff" + valid, valid + "\ufeff", "\ufeff", valid + "x", "{}{}", "1e999"]) {
      const analysis = checkAll(content);
      expect(analysis.plan).toBeNull();
      expect(analysis.errors.map(e => e.rule), JSON.stringify(content.slice(0, 20))).toContain("E1");
    }
    for (const content of ["{}", "{\"format\":1}", JSON.stringify({ ...transferFixture(), scope: 5 }), JSON.stringify({ ...transferFixture(), phases: "x" }), JSON.stringify({ ...transferFixture(), project: [] })]) {
      expect(checkAll(content).errors.length).toBeGreaterThan(0);
    }
  });

  it("survives seeded text corruption of valid files (truncation, garbage, invalid escapes)", () => {
    const random = seededRandom(0x5eed_0004);
    const sources = [JSON.stringify(transferFixture()), JSON.stringify(richFixture(), null, 2)];
    for (let i = 0; i < 400; i++) {
      let content = random.pick(sources);
      for (let n = 1 + random.int(3); n > 0; n--) content = mutateText(random, content, jsonAlphabet);
      checkAll(content);
    }
  });

  it("survives seeded structural replacement with wrong types, localized numbers and odd text", () => {
    const random = seededRandom(0x5eed_1004);
    const document = richFixture(), allPaths = paths(document);
    for (let i = 0; i < 600; i++) {
      let mutated: unknown = document;
      for (let n = 1 + random.int(2); n > 0; n--) mutated = replaceAt(mutated, random.pick(allPaths), random.pick(weirdValues), random);
      checkAll(JSON.stringify(mutated));
    }
  });

  it("never coerces localized or non-canonical numbers in decimal fields (invariant 23/26)", () => {
    const fields: [string, (doc: ProjectTransferDocument, value: string) => void][] = [
      ["directEffortHours", (doc, v) => { (doc.scope!.children![0] as TransferWorkPackage).estimate!.inputs = { directEffortHours: v, commercialMode: "EFFORT_DRIVEN" }; }],
      ["allocation value", (doc, v) => { (doc.scope!.children![0] as TransferWorkPackage).estimate!.phaseAllocation.rows[0]!.value = v; }],
      ["resource percent", (doc, v) => { (doc.scope!.children![0] as TransferWorkPackage).resources = [{ resourceType: "PLC", phase: "design", percent: v }]; }],
      ["buffer rate", (doc, v) => { (doc.scope!.children![0] as TransferWorkPackage).estimate!.inputs = { directEffortHours: "10", commercialMode: "FIXED", commercialBufferRate: v }; }],
      ["duration", (doc, v) => { doc.phases![0]!.workingDurationMinutes = v; }],
      ["legacy novelty", (doc, v) => { doc.scope!.children!.push({ ...transferWorkPackage("legacy"), estimate: { model: "legacy_psp", inputs: { workPackageType: "Robot task", sizeOrDirectHours: "M", novelty: v, commercialMode: "EFFORT_DRIVEN" }, phaseAllocation: { mode: "PERCENT", rows: [{ phase: "design", value: "100" }] } } }); }],
      ["legacy size hours", (doc, v) => { doc.scope!.children!.push({ ...transferWorkPackage("legacy"), estimate: { model: "legacy_psp", inputs: { workPackageType: "", sizeOrDirectHours: v, commercialMode: "EFFORT_DRIVEN" }, phaseAllocation: { mode: "PERCENT", rows: [{ phase: "design", value: "100" }] } } }); }],
    ];
    const localized = ["1,5", "10,0", "1'000", "1 000", "1.000,5", "1e1", "1E1", "+10", "-10", ".5", "10.", "0x0A", "NaN", "Infinity", "١٠", "１０", "10%", " 10", "10 ", "10\u00a0"];
    for (const [name, apply] of fields) for (const value of localized) {
      // The published legacy calculator trims its size/hours text (260722 semantics); unchanged here.
      if (name === "legacy size hours" && [" 10", "10 ", "10\u00a0"].includes(value)) continue;
      const doc = transferFixture(); apply(doc, value);
      const analysis = checkAll(JSON.stringify(doc));
      expect.soft(analysis.plan, `${name}=${JSON.stringify(value)}`).toBeNull();
      expect.soft(analysis.errors.length, `${name}=${JSON.stringify(value)}`).toBeGreaterThan(0);
    }
  });

  it("refuses JSON numbers where decimal strings are required, including overflow and exponent forms", () => {
    const valid = JSON.stringify(transferFixture());
    for (const token of ["10", "10.0", "1e1", "1E+1", "-0", "1e999", "-1e999", "0.1e-400", "123456789012345678901234567890"]) {
      const content = valid.replace('"directEffortHours":"10"', `"directEffortHours":${token}`);
      expect(content).not.toBe(valid);
      expect(checkAll(content).plan, `directEffortHours ${token}`).toBeNull();
      const sequence = JSON.stringify({ ...transferFixture(), source: { kind: "EXPORT", changeSequence: 1 } }).replace('"changeSequence":1', `"changeSequence":${token}`);
      const analysis = checkAll(sequence);
      // JSON number semantics: equal integers and IEEE underflow to 0 are the same number for JSON.parse.
      if (!/^(10|10\.0|1e1|1E\+1|-0|0\.1e-400)$/.test(token)) expect(analysis.plan, `changeSequence ${token}`).toBeNull();
    }
    for (const token of ["NaN", "Infinity", "-Infinity", "01", "+1", ".5", "1.", "0x10"]) {
      // Not JSON numbers at all: the reader refuses them as invalid JSON (E1), in a value and in a source field.
      expect(checkAll(valid.replace('"reasonCode":"OTHER"', `"reasonCode":${token}`)).plan).toBeNull();
      expect(checkAll(JSON.stringify({ ...transferFixture(), source: { kind: "EXPORT", changeSequence: 1 } }).replace('"changeSequence":1', `"changeSequence":${token}`)).errors.map(e => e.rule)).toContain("E1");
    }
  });

  it("detects duplicate members however they are spelled, and only within one object", () => {
    const duplicates = [
      '{"format":"a","format":"b"}', '{"format":"a","\\u0066ormat":"b"}', '{"a":{"x":1,"x":2}}', '{"a":[{"k":1},{"k":2,"k":3}]}',
      '{"__proto__":1,"__proto__":2}', '{"a\\"b":1,"a\\u0022b":2}', '{"\\ud83d\\ude00":1,"😀":2}', '{"" : 1, "":2}',
    ];
    for (const content of duplicates) expect(checkAll(content).errors.map(e => e.message).join(" ")).toMatch(/Duplicate property/);
    for (const content of ['{"a":{"x":1},"b":{"x":1}}', '[{"k":1},{"k":2}]', '{"a":"\\"k\\":","k":1}', '{"a":["k","k"]}']) expect(checkAll(content).errors.map(e => e.message).join(" ")).not.toMatch(/Duplicate property/);
  });

  it("refuses invalid Unicode in values and keys (lone surrogates, NUL) without throwing", () => {
    const doc = transferFixture();
    for (const bad of ["\ud800", "\udc00", "x\ud800y", "\u0000", "a\udfff"]) {
      for (const content of [JSON.stringify({ ...doc, project: { code: "IMPORT-TEST", name: bad } }), JSON.stringify(doc).replace('"Work"', JSON.stringify(bad)), JSON.stringify({ ...doc, [bad]: 1 }),
        JSON.stringify(doc).replace('"title":"Work"', `"title":"${bad === "\u0000" ? "\\u0000" : `\\u${bad.charCodeAt(bad.length > 1 ? 1 : 0).toString(16)}`}"`)]) {
        const analysis = checkAll(content);
        expect(analysis.plan).toBeNull();
      }
    }
  });

  it("bounds hostile nesting outside and inside the recursive tree before the schema runs", () => {
    const deepArray = (n: number) => "[".repeat(n) + "]".repeat(n), deepObject = (n: number) => '{"a":'.repeat(n) + "1" + "}".repeat(n);
    const valid = transferFixture();
    const hostile = [
      deepArray(200_000), deepObject(100_000),
      JSON.stringify({ ...valid, reviewNotes: "@" }).replace('"@"', deepArray(100_000)),
      JSON.stringify({ ...valid, reviewNotes: { assumptions: "@" } }).replace('"@"', deepObject(50_000)),
      JSON.stringify(valid).replace('"inputs":{', `"inputs":{"extra":${deepArray(50_000)},`),
      JSON.stringify(valid).replace('"phaseAllocation":{', `"phaseAllocation":{"rows2":${deepObject(50_000)},`),
    ];
    for (const content of hostile) expect(checkAll(content).plan).toBeNull();
    // Built as text: JSON.stringify itself recurses and would overflow on deep test trees.
    const chain = (depth: number, kind: "scope" | "phases") => {
      const shell = JSON.stringify({ ...valid, [kind]: "@" });
      if (kind === "scope") {
        let open = "", close = "";
        for (let i = 1; i < depth; i++) { open += `{"ref":"g${i}","type":"GROUP","title":"G${i}","children":[`; close += "]}"; }
        return shell.replace('"@"', open + JSON.stringify(transferWorkPackage("leaf")) + close);
      }
      let open = "", close = "";
      for (let i = 1; i < depth; i++) { open += `{"ref":"p${i}","name":"P${i}","children":[`; close += "]}"; }
      return shell.replace('"@"', "[" + open + '{"ref":"design","name":"Design"}' + close + ',{"ref":"test","name":"Testing"}]');
    };
    expect(checkAll(chain(PROJECT_TRANSFER_LIMITS.maxDepth, "scope")).errors).toEqual([]);
    expect(checkAll(chain(PROJECT_TRANSFER_LIMITS.maxDepth, "phases")).errors.filter(e => e.rule === "E13")).toEqual([]);
    for (const kind of ["scope", "phases"] as const) for (const depth of [PROJECT_TRANSFER_LIMITS.maxDepth + 1, 5_000]) {
      expect(checkAll(chain(depth, kind)).errors.map(e => e.rule)).toContain("E13");
    }
  }, 30_000);

  it("enforces count and byte limits at, just over and far over the boundary", () => {
    const valid = transferFixture();
    const items = (n: number) => JSON.stringify({ ...valid, scope: { ref: "root", type: "GROUP", title: "Project", children: Array.from({ length: n - 1 }, (_, i) => transferWorkPackage(`w${i}`)) } });
    expect(checkAll(items(PROJECT_TRANSFER_LIMITS.maxScopeItems)).errors.filter(e => e.rule === "E13")).toEqual([]);
    expect(checkAll(items(PROJECT_TRANSFER_LIMITS.maxScopeItems + 1)).errors.map(e => e.rule)).toContain("E13");
    const phases = (n: number) => JSON.stringify({ ...valid, phases: [{ ref: "design", name: "Design" }, { ref: "test", name: "T" }, ...Array.from({ length: n - 2 }, (_, i) => ({ ref: `p${i}`, name: "P" }))] });
    expect(checkAll(phases(PROJECT_TRANSFER_LIMITS.maxPhases)).errors.filter(e => e.rule === "E13")).toEqual([]);
    expect(checkAll(phases(PROJECT_TRANSFER_LIMITS.maxPhases + 1)).errors.map(e => e.rule)).toContain("E13");
    // Bytes, not UTF-16 code units: pad with a two-byte character to sit exactly at and one byte over the limit.
    const shell = JSON.stringify({ ...valid, reviewNotes: { assumptions: ["@"] } });
    const room = PROJECT_TRANSFER_LIMITS.maxBytes - new TextEncoder().encode(shell).length + 1;
    const padded = (bytes: number) => shell.replace('"@"', JSON.stringify("é".repeat(Math.floor(bytes / 2)) + "a".repeat(bytes % 2)));
    const atLimit = checkAll(padded(room));
    expect(atLimit.errors).toEqual([]);
    expect(checkAll(padded(room + 1)).errors.map(e => e.rule)).toEqual(["E13"]);
    // One huge title string and a huge array of strings stay bounded in time.
    expect(checkAll(JSON.stringify({ ...valid, project: { code: "IMPORT-TEST", name: "n".repeat(PROJECT_TRANSFER_LIMITS.maxBytes - 1000) } })).plan).toBeNull();
    expect(checkAll(JSON.stringify({ ...valid, reviewNotes: { assumptions: Array.from({ length: 200_000 }, () => "a ") } })).plan).toBeNull();
    expect(checkAll(JSON.stringify({ ...valid, tags: Array.from({ length: 200_000 }, () => ({ category: "F", name: "x" })) })).plan).toBeNull();
  }, 60_000);

  it("caps issue lists on very many distinct failures and blocks the plan", () => {
    const valid = transferFixture();
    const content = JSON.stringify({ ...valid, scope: { ref: "root", type: "GROUP", title: "Project", children: Array.from({ length: 4_999 }, (_, i) => ({ ref: `W${i}`, type: "WORK_PACKAGE", title: " bad " })) } });
    const analysis = checkAll(content);
    expect(analysis.plan).toBeNull();
    expect(analysis.errors.length + analysis.warnings.length).toBeLessThanOrEqual(500);
    // D-124: early-stopped validation reports an unknown omitted count instead of a number.
    expect(analysis.truncatedIssueCount > 0 || analysis.omittedIssueCountUnknown === true).toBe(true);
    expect(analysis.errors.map(e => e.id)).toContain("E13:/issues");
  });
});
