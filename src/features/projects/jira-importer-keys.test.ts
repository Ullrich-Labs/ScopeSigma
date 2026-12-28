import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildJiraExport, jiraImporterTasks } from "@/domain/jira-export/jira-export";
import { TRIAL_IDS as id, trialThreeInput } from "@/domain/jira-export/trial-fixture";
import { JIRA_EXPORT_REVIEW_NOTE, JIRA_KEY_MESSAGE, JIRA_NOTHING_TO_EXPORT, jiraEpicsDownloadAnnouncement, jiraImporterKeyLabel, jiraImporterKeysAfterEpicsDownload, jiraImporterKeysReason, jiraImporterSameNameHint, jiraImporterShownProblem, jiraNoEpicTasksReason, jiraNothingExported } from "./jira-importer-keys";
import { JiraImporterSteps } from "./jira-importer-steps";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReactElement, ReactNode } from "react";
import { ExistingEpicKeyField, JIRA_EXPORT_WAIT_MESSAGE, JiraExportFooter, JiraExportFooterNote, jiraNoTasksReason, type JiraExportFooterProps } from "./jira-export-parts";

/** The key fields as the dialog renders them, with the dialog's rule for which problem a field shows. */
function renderKeyFields(typed: Record<string, string>, state: { attempted: boolean; touched: Set<string> }) {
  const pkg = buildJiraExport(trialThreeInput()).importer, { epics } = jiraImporterTasks(pkg, typed);
  return renderToStaticMarkup(createElement(JiraImporterSteps, {
    idPrefix: "t", mode: "epics-and-tasks", issueType: "Task", epics, keys: typed, taskRows: pkg.taskRows, onKey: () => undefined, onLeave: () => undefined,
    shown: epic => jiraImporterShownProblem(epic, state), tasksReasonId: "t-reason", tasksReason: jiraImporterKeysReason(epics), hours: null, keysCleared: false,
  }));
}

const epic = (row: number, sameName: number[]) => ({ summary: "Build - Packaging", row, groupLabel: `grpid-g${row}`, sameName });

describe("importer key fields (#785)", () => {
  it("labels epics with the same name by their row in the epics file and keeps unique names unchanged", () => {
    expect(jiraImporterKeyLabel(epic(1, []))).toBe("Key of Build - Packaging");
    expect([jiraImporterKeyLabel(epic(2, [3])), jiraImporterKeyLabel(epic(3, [2]))])
      .toEqual(["Key of Build - Packaging (row 2 of the epics file)", "Key of Build - Packaging (row 3 of the epics file)"]);
    expect(jiraImporterSameNameHint(epic(1, []))).toBeNull();
    expect(jiraImporterSameNameHint(epic(2, [3]))).toBe("Same name as the epic in row 3. In Jira, copy the key of the epic labelled grpid-g2.");
    expect(jiraImporterSameNameHint(epic(2, [3, 5]))).toBe("Same name as the epic in rows 3, 5. In Jira, copy the key of the epic labelled grpid-g2.");
  });

  it("refuses a key typed twice with a plain message at the field and above the fields", () => {
    expect(JIRA_KEY_MESSAGE.duplicate).toBe("You already used this key for another epic. Enter a separate Jira key for each epic.");
    expect(jiraImporterKeysReason([{ problem: "duplicate" }, { problem: "duplicate" }, { problem: null }]))
      .toBe("Each new epic needs its own Jira key: 2 epics have the same key. Correct the keys to get the tasks file.");
    expect(jiraImporterKeysReason([{ problem: "missing" }, { problem: "malformed" }, { problem: "duplicate" }]))
      .toBe("Type the Jira key of every new epic to get the tasks file (2 missing).");
    expect(jiraImporterKeysReason([{ problem: null }])).toBeNull();
    for (const message of Object.values(JIRA_KEY_MESSAGE)) expect(message).not.toMatch(/duplicate|ref|grpid/i);
  });

  it("marks both fields of a key typed twice invalid with the duplicate message once they were left", () => {
    const design = `${id.packaging}/${id.design}`, build = `${id.packaging}/${id.build}`;
    const html = renderKeyFields({ [design]: "PLAY-134", [build]: "play-134" }, { attempted: false, touched: new Set([design, build]) });
    for (const ref of [design, build]) {
      expect(html).toMatch(new RegExp(`<input id="t-epic-${ref}"[^>]*aria-invalid="true"[^>]*aria-describedby="t-epic-${ref}-error"`));
      expect(html).toContain(`<small id="t-epic-${ref}-error" class="numeric-input-error">${JIRA_KEY_MESSAGE.duplicate}</small>`);
    }
    expect(html).toContain("Each new epic needs its own Jira key: 2 epics have the same key.");
    // Before the fields are left or the tasks file is attempted, no message shows; after an attempt, both show.
    expect(renderKeyFields({ [design]: "PLAY-134", [build]: "PLAY-134" }, { attempted: false, touched: new Set() })).not.toContain("aria-invalid");
    expect(renderKeyFields({ [design]: "PLAY-134", [build]: "PLAY-134" }, { attempted: true, touched: new Set() }).match(/aria-invalid="true"/g)).toHaveLength(2);
  });

  it("clears typed keys, left fields and the attempt when a new epics file is downloaded", () => {
    expect(jiraImporterKeysAfterEpicsDownload({ a: "PLAY-1", b: "" })).toEqual({ keys: {}, touched: new Set(), attempted: false, cleared: true });
    expect(jiraImporterKeysAfterEpicsDownload({ a: " " }).cleared).toBe(false);
  });

  it("treats epic names that differ only in case or surrounding spaces as the same name", () => {
    const pkg = { epics: [{ ref: "g1/p", summary: "Build - Packaging" }, { ref: "g2/p", summary: " build - packaging " }, { ref: "g3/p", summary: "Build - Sealing" }], epicsCsv: null, taskRows: [] };
    expect(jiraImporterTasks(pkg, {}).epics.map(epic => epic.sameName)).toEqual([[2], [1], []]);
  });

  it("says that typed keys were cleared when a new epics file is downloaded", () => {
    expect(jiraEpicsDownloadAnnouncement("epics.csv", {})).toBe("epics.csv download started.");
    expect(jiraEpicsDownloadAnnouncement("epics.csv", { a: " " })).toBe("epics.csv download started.");
    expect(jiraEpicsDownloadAnnouncement("epics.csv", { a: "PLAY-1" }))
      .toBe("epics.csv download started. Earlier epic keys were cleared; enter the keys of the new epics after importing them in Jira.");
  });
});

describe("Jira export polish (#797)", () => {
  const steps = (issueType: "Task" | "Story", mode: "epics-and-tasks" | "existing-epics" = "epics-and-tasks") => {
    const input = trialThreeInput();
    input.issueType = issueType;
    if (mode === "existing-epics") { input.mode = mode; input.epicKeys = { [id.packaging]: "PLAY-9" }; }
    const pkg = buildJiraExport(input).importer, { epics } = jiraImporterTasks(pkg, {});
    return renderToStaticMarkup(createElement(JiraImporterSteps, {
      idPrefix: "t", mode, issueType, epics, keys: {}, taskRows: pkg.taskRows, onKey: () => undefined, onLeave: () => undefined,
      shown: () => null, tasksReasonId: "t-reason", tasksReason: null, hours: "53.75", keysCleared: false,
    }));
  };

  /** The footer as the dialog renders it; `calls` records which callback each click reached. */
  const footer = (overrides: Partial<JiraExportFooterProps>) => {
    const calls: string[] = [];
    const record = (name: string) => () => { calls.push(name); };
    const props: JiraExportFooterProps = {
      noteId: "r", tasksDescribedBy: "r", route: "rovo", mode: "epics-and-tasks", response: null, held: null,
      ready: false, epicsReady: false, tasksReady: false, loading: false, keysRefused: false, epicKeyProblems: false, waiting: false, reason: "Preparing the export…", status: "",
      onCopy: record("copy"), onDownloadInstructions: record("download-instructions"), onDownloadEpics: record("download-epics"), onDownloadTasks: record("download-tasks"),
      onShowKeyMessages: record("key-messages"), onShowEpicKeyMessages: record("epic-key-messages"), onWait: record("wait"), onClose: record("close"), ...overrides,
    };
    // The footer is stateless: calling it gives the element tree whose buttons the dialog shows.
    const tree = JiraExportFooter(props);
    const buttons: Array<{ text: string; click: () => void }> = [];
    const walk = (node: ReactNode) => {
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (!node || typeof node !== "object" || !("props" in node)) return;
      const element = node as ReactElement<{ children?: ReactNode; onClick?: () => void }>;
      if (element.type === "button") buttons.push({ text: renderToStaticMarkup(element).replace(/<[^>]+>/g, ""), click: element.props.onClick! });
      walk(element.props.children);
    };
    walk(tree);
    const click = (text: string) => buttons.find(button => button.text === text)!.click();
    return { html: renderToStaticMarkup(tree), click, calls, buttons: buttons.map(button => button.text), props };
  };
  const note = (html: string) => html.match(/<span class="editing-footer-note" id="r">([^<]*)<\/span>/)?.[1] ?? "";

  it("footer: after Task → Story → Task the importer footer shows the run label inside the tasks file, not the newer response's", () => {
    const at = (time: string) => { const input = trialThreeInput(); input.exportedAt = new Date(time); return buildJiraExport(input); };
    const first = at("2026-11-28T12:11:00Z"), later = at("2026-11-28T12:15:00Z");
    expect(first.runLabel).not.toBe(later.runLabel);
    const keys = { [`${id.packaging}/${id.design}`]: "PLAY-134", [`${id.packaging}/${id.build}`]: "PLAY-135" };
    const tasksCsv = jiraImporterTasks(first.importer, keys).tasksCsv!;
    const shown = note(footer({ route: "importer", ready: true, tasksReady: true, response: later, held: first }).html);
    expect(shown).toBe(`Run label: ${first.runLabel}`);
    expect(tasksCsv).toContain(shown.replace("Run label: ", ""));
    expect(tasksCsv).not.toContain(later.runLabel);
    // Without a held response (Rovo route, or before the epics download) the current response's label shows.
    expect(note(footer({ route: "rovo", ready: true, response: later, held: first }).html)).toBe(`Run label: ${later.runLabel}`);
    expect(note(footer({ route: "importer", ready: true, response: later, held: null }).html)).toBe(`Run label: ${later.runLabel}`);
  });

  it("footer: Copy and every download clicked while the export is prepared show the wait message, never nothing", () => {
    expect(JIRA_EXPORT_WAIT_MESSAGE).toBe("Still updating the export for your latest change. Wait a moment and try again.");
    const cases: Array<[Partial<JiraExportFooterProps>, string]> = [
      [{ route: "rovo" }, "Copy instructions"], [{ route: "rovo" }, "Download instructions (.md)"],
      [{ route: "importer", mode: "epics-and-tasks" }, "Download epics file (.csv)"], [{ route: "importer", mode: "existing-epics" }, "Download tasks file (.csv)"],
    ];
    for (const [overrides, text] of cases) {
      // Right after a valid key was typed: no key problem, the request is still pending.
      let waiting = false;
      const pending = footer({ ...overrides, loading: true, onWait: () => { waiting = true; } });
      expect(note(pending.html)).toBe("Preparing the export…");
      pending.click(text);
      expect(waiting).toBe(true);
      expect(note(footer({ ...overrides, loading: true, waiting }).html)).toBe(JIRA_EXPORT_WAIT_MESSAGE);
      // Once the export is ready the message gives way to the run label.
      expect(note(footer({ ...overrides, loading: false, waiting, ready: true, response: { runLabel: "wpexport-1" } }).html)).toBe("Run label: wpexport-1");
    }
    // A wrong key shows the key messages instead; a ready button runs its action.
    const wrongKey = footer({ route: "rovo", loading: true, keysRefused: true });
    wrongKey.click("Copy instructions");
    expect(wrongKey.calls).toEqual(["key-messages"]);
    const ready = footer({ route: "rovo", ready: true });
    ready.click("Copy instructions"); ready.click("Download instructions (.md)");
    expect(ready.calls).toEqual(["copy", "download-instructions"]);
  });

  it("dialog: renders this footer with the held response and turns onWait into the visible wait message", () => {
    const source = readFileSync(join(__dirname, "jira-export-dialog.tsx"), "utf8");
    expect(source.match(/<JiraExportFooter\b/g)).toHaveLength(1);
    expect(source).toMatch(/<JiraExportFooter[\s\S]*\bresponse=\{selection \?\? null\}[\s\S]*\bheld=\{heldNow\}/);
    expect(source).toMatch(/<JiraExportFooter[\s\S]*\bwaiting=\{waiting\}[\s\S]*\bonWait=\{\(\) => setWaiting\(true\)\}/);
    // No second footer, run label or package button outside the footer component.
    expect(source).not.toMatch(/Run label:|<button[^>]*>[^<]*(Copy instructions|Download)/);
    expect(source).not.toMatch(/<footer\b/);
  });

  it("footer: shows the reason while the export is not ready", () => {
    expect(renderToStaticMarkup(createElement(JiraExportFooterNote, { id: "r", waiting: false, ready: false, runLabel: "wpexport-1", reason: "Tick at least one group." })))
      .toBe('<span class="editing-footer-note" id="r">Tick at least one group.</span>');
  });

  it("refuses one-letter space keys with a message that states the two-character rule, in both key fields", () => {
    const existing = renderToStaticMarkup(createElement(ExistingEpicKeyField, { inputId: "k", title: "Packaging", value: "A-1", shown: "malformed", onChange: () => undefined, onBlur: () => undefined }));
    expect(existing).toContain('<small id="k-error" class="numeric-input-error">Not a Jira key. Use the space key (at least 2 characters), a hyphen and a number, like ABC-123.</small>');
    expect(existing).toMatch(/<input id="k"[^>]*aria-invalid="true"[^>]*aria-describedby="k-error"/);
    const design = `${id.packaging}/${id.design}`, build = `${id.packaging}/${id.build}`;
    const html = renderKeyFields({ [design]: "PLAY-134", [build]: "A-1" }, { attempted: true, touched: new Set() });
    expect(html).toContain(`<small id="t-epic-${build}-error" class="numeric-input-error">Not a Jira key. Use the space key (at least 2 characters), a hyphen and a number, like ABC-123.</small>`);
    expect(html).not.toContain(`t-epic-${design}-error`);
  });

  it("importer steps say story or task after the chosen work type", () => {
    const story = steps("Story");
    expect(story).toContain("Download the <strong>tasks file</strong> with the stories and import it the same way. Each story&#x27;s Parent is set to the epic key you typed.");
    expect(story).toContain("open one story in Jira and check its original estimate");
    expect(story).toContain("hours listed below (all stories together: 53.75 h)");
    expect(story).toContain("<summary>All 5 stories and their hours</summary>");
    expect(story.replace(/<[^>]+>/g, "")).not.toMatch(/\b(task|tasks)\b(?! file)/);
    expect(steps("Story", "existing-epics")).toContain("Each story&#x27;s Parent is set to its existing epic key.");
    const task = steps("Task");
    expect(task).toContain("Download the <strong>tasks file</strong> and import it the same way. Each task&#x27;s Parent is set to the epic key you typed.");
    expect(task).toContain("hours listed below (all tasks together: 53.75 h)");
    expect(task).toContain("<summary>All 5 tasks and their hours</summary>");
  });

  it("says stories or tasks when a selection has nothing for the tasks file", () => {
    expect(jiraNoTasksReason("Story")).toBe("No stories to export: none of the selected work packages have expected effort yet.");
    expect(jiraNoTasksReason("Task")).toBe("No tasks to export: none of the selected work packages have expected effort yet.");
  });
});

describe("nothing to export and the review notes (#1040 review)", () => {
  it("says Nothing to export, not Ready or no expected effort, when every work package lacks an Epic group above", () => {
    for (const mode of ["epics-and-tasks", "existing-epics"] as const) {
      const selection = buildJiraExport({ ...trialThreeInput(), mode, epicGroupIds: [] });
      expect(selection.notExported.every(entry => entry.reason === "no-epic")).toBe(true);
      expect(jiraNothingExported(selection)).toBe(true);
      expect(jiraNoEpicTasksReason(selection.notExported)).toBe(JIRA_NOTHING_TO_EXPORT);
      expect(JIRA_NOTHING_TO_EXPORT).not.toMatch(/Ready to export|expected effort/);
    }
    // A normal export is ready, and missing estimates alone keep the "no expected effort" reason.
    expect(jiraNothingExported(buildJiraExport(trialThreeInput()))).toBe(false);
    expect(jiraNoEpicTasksReason([{ reason: "no-estimate" }])).toBeNull();
  });

  it("tells the reader what is left out, that changed estimates are corrected in Jira by hand and where the space is chosen", () => {
    expect(JIRA_EXPORT_REVIEW_NOTE).toContain("Not exported");
    expect(JIRA_EXPORT_REVIEW_NOTE).toContain("corrected in Jira by hand");
    expect(JIRA_EXPORT_REVIEW_NOTE).toContain("chosen in Jira");
  });
});
